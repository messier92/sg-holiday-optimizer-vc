import {
    analyzeBreaks,
    buildCalendarDays,
    computeUsableCreditedOIL,
    diffCalendarDays,
    extractICTPeriods,
    generateCandidateBreakIntervals,
    generateCandidateICTSchedules,
    getMaxConsecutivePTORun,
    isDateInProhibitedRange,
    isWorkingDayAllowedForPTO,
    partitionLeaveIntoOffInLieuAndPTO,
    type CandidateBreakInterval
} from '../calendar/index.ts';
import {
    compareEvaluations,
    computeIntervalObjectiveWeight,
    evaluateObjective
} from '../objectives/index.ts';
import type {
    BreakCategoryCounts,
    BreakCategoryName,
    BreakDetail,
    CalendarDay,
    SharedOptimizationInput,
    SharedOptimizationRules
} from '../types/index.ts';

export interface FeasibilityCheck {
    feasible: boolean;
    reasons: string[];
    availablePTO: number;
    usableCreditedOILCount: number;
    effectiveAvailableLeave: number;
    requiredEligibleDates: string[];
    availableICT: number;
    fixedICTDates: string[];
}

/**
 * Performs a fast up-front check for structural infeasibility before running a solver.
 */
export function checkUpfrontFeasibility(
    input: SharedOptimizationInput,
    calendarDays?: CalendarDay[]
): FeasibilityCheck {
    const reasons: string[] = [];
    const { startDate, endDate, ptoAllowance, publicHolidays, rules } = input;
    const days =
        calendarDays ??
        buildCalendarDays(
            startDate,
            endDate,
            publicHolidays,
            rules.restrictions,
            rules.ict,
            rules.saturdayHolidays
        );

    if (!startDate || !endDate || startDate > endDate || days.length === 0) {
        reasons.push('Selected date range is invalid or empty.');
    }

    const availablePTO = Math.max(0, ptoAllowance - rules.allocation.reservePTODays);
    const { usableCreditedOILCount } = computeUsableCreditedOIL(days, rules, publicHolidays);
    const effectiveAvailableLeave = availablePTO + usableCreditedOILCount;

    if (rules.allocation.reservePTODays > ptoAllowance) {
        reasons.push(
            `Reserved PTO days (${rules.allocation.reservePTODays}) exceed total PTO allowance (${ptoAllowance}).`
        );
    }

    if (rules.allocation.minPTOToAllocate > effectiveAvailableLeave) {
        reasons.push(
            `Minimum PTO to allocate (${rules.allocation.minPTOToAllocate}) exceeds available leave pool (${effectiveAvailableLeave}).`
        );
    }

    // Check conflicts between requiredPTODates and blackoutDates / prohibitedDateRanges
    const blackoutSet = new Set(rules.restrictions.blackoutDates);
    const dayByDate = new Map<string, CalendarDay>();
    for (const d of days) dayByDate.set(d.date, d);

    const requiredEligibleSet = new Set<string>();
    for (const reqDate of rules.restrictions.requiredPTODates) {
        if (blackoutSet.has(reqDate) || isDateInProhibitedRange(reqDate, rules.restrictions)) {
            reasons.push(`Conflicting restriction: ${reqDate} is marked as both Required PTO and Blackout/Prohibited.`);
        }
        const calDay = dayByDate.get(reqDate);
        if (!calDay) {
            reasons.push(`Required PTO date ${reqDate} is outside the selected date range (${startDate} to ${endDate}).`);
        } else if (!calDay.isEligibleWorkingDay) {
            reasons.push(`Required PTO date ${reqDate} falls on a weekend or public holiday and cannot consume PTO.`);
        } else if (!isWorkingDayAllowedForPTO(calDay, rules)) {
            reasons.push(`Required PTO date ${reqDate} violates adjacency or blackout restrictions.`);
        } else {
            requiredEligibleSet.add(reqDate);
        }
    }

    for (const reqRange of rules.restrictions.requiredDateRanges ?? []) {
        if (!reqRange.startDate || !reqRange.endDate || reqRange.startDate > reqRange.endDate) {
            reasons.push('Invalid Required PTO date range.');
            continue;
        }
        if (reqRange.startDate < startDate || reqRange.endDate > endDate) {
            reasons.push(
                `Required PTO range [${reqRange.startDate} to ${reqRange.endDate}] is outside the selected date range (${startDate} to ${endDate}).`
            );
            continue;
        }
        let eligibleInRange = 0;
        for (const d of days) {
            if (d.date < reqRange.startDate || d.date > reqRange.endDate) continue;
            if (blackoutSet.has(d.date) || isDateInProhibitedRange(d.date, rules.restrictions)) {
                reasons.push(
                    `Conflicting restriction: ${d.date} is marked as both Required PTO and Prohibited.`
                );
            }
            if (d.isEligibleWorkingDay) {
                eligibleInRange++;
                if (!isWorkingDayAllowedForPTO(d, rules)) {
                    reasons.push(
                        `Required PTO date ${d.date} violates adjacency or prohibited restrictions.`
                    );
                } else {
                    requiredEligibleSet.add(d.date);
                }
            }
        }
        if (eligibleInRange === 0) {
            reasons.push(
                `Required PTO range [${reqRange.startDate} to ${reqRange.endDate}] contains no eligible working days.`
            );
        }
    }

    const requiredEligibleDates = Array.from(requiredEligibleSet).sort();

    if (requiredEligibleDates.length > effectiveAvailableLeave) {
        reasons.push(
            `Required PTO dates (${requiredEligibleDates.length}) exceed available leave allowance (${effectiveAvailableLeave}).`
        );
    }

    const allowedWorkingDays = days.filter(d => isWorkingDayAllowedForPTO(d, rules));

    if (rules.allocation.minPTOToAllocate > allowedWorkingDays.length) {
        reasons.push(
            `Minimum PTO to allocate (${rules.allocation.minPTOToAllocate}) exceeds eligible non-blackout working days (${allowedWorkingDays.length}).`
        );
    }

    if (!rules.allocation.allowUnusedPTO && effectiveAvailableLeave > allowedWorkingDays.length) {
        reasons.push(
            `Allow unused PTO is disabled, but available leave pool (${effectiveAvailableLeave}) exceeds eligible working days (${allowedWorkingDays.length}).`
        );
    }

    if (
        rules.allocation.maxConsecutivePTOWorkingDays !== null &&
        rules.allocation.maxConsecutivePTOWorkingDays <= 0 &&
        (requiredEligibleDates.length > 0 || rules.allocation.minPTOToAllocate > 0 || (!rules.allocation.allowUnusedPTO && availablePTO > 0))
    ) {
        reasons.push('Maximum consecutive PTO working days is set to 0 while positive PTO allocation is required.');
    }

    if (
        rules.distribution.maxNumberOfBreaks !== null &&
        rules.distribution.minNumberOfBreaks > rules.distribution.maxNumberOfBreaks
    ) {
        reasons.push(
            `Minimum number of breaks (${rules.distribution.minNumberOfBreaks}) exceeds maximum number of breaks (${rules.distribution.maxNumberOfBreaks}).`
        );
    }

    for (const catKey of ['short', 'medium', 'long', 'extended'] as const) {
        const cat = rules.breakDuration[catKey];
        if (cat.enabled && cat.maxCount !== null && cat.minCount > cat.maxCount) {
            reasons.push(
                `Category "${catKey}" minimum break count (${cat.minCount}) exceeds its maximum count (${cat.maxCount}).`
            );
        }
    }

    // ICT Feasibility Checks
    const ict = rules.ict;
    let availableICT = 0;
    const fixedICTDateSet = new Set<string>();

    if (ict?.enabled) {
        availableICT = Math.max(0, ict.annualICTQuota - ict.reserveICTDays);
        if (ict.reserveICTDays > ict.annualICTQuota) {
            reasons.push(
                `Reserved ICT days (${ict.reserveICTDays}) exceed annual ICT quota (${ict.annualICTQuota}).`
            );
        }
        if (ict.minICTDaysToAllocate > availableICT) {
            reasons.push(
                `Minimum ICT days to allocate (${ict.minICTDaysToAllocate}) exceeds available ICT quota (${availableICT}).`
            );
        }
        const minICTReq = ict.allowUnusedICTQuota ? ict.minICTDaysToAllocate : availableICT;
        if (minICTReq > days.length) {
            reasons.push(
                `Required ICT calendar days (${minICTReq}) exceed total calendar days in date range (${days.length}).`
            );
        }
        if (
            ict.maxPeriodDuration !== null &&
            ict.minPeriodDuration > ict.maxPeriodDuration
        ) {
            reasons.push(
                `Minimum ICT period duration (${ict.minPeriodDuration}) exceeds maximum ICT period duration (${ict.maxPeriodDuration}).`
            );
        }

        const effMaxPeriods = !ict.allowMultipleICTPeriods
            ? 1
            : ict.maxNumberOfICTPeriods;
        if (effMaxPeriods !== null && ict.minNumberOfICTPeriods > effMaxPeriods) {
            reasons.push(
                `Minimum number of ICT periods (${ict.minNumberOfICTPeriods}) exceeds maximum allowed ICT periods (${effMaxPeriods}).`
            );
        }
        if (
            effMaxPeriods !== null &&
            ict.maxPeriodDuration !== null &&
            effMaxPeriods * ict.maxPeriodDuration < minICTReq
        ) {
            reasons.push(
                `Maximum possible ICT days (${effMaxPeriods} period(s) × ${ict.maxPeriodDuration}d = ${
                    effMaxPeriods * ict.maxPeriodDuration
                }d) is less than required ICT allocation (${minICTReq}d).`
            );
        }

        // Validate fixed ICT periods
        const sortedFixed = [...ict.fixedICTPeriods].sort((a, b) =>
            a.startDate.localeCompare(b.startDate)
        );
        if (effMaxPeriods !== null && sortedFixed.length > effMaxPeriods) {
            reasons.push(
                `Fixed ICT periods (${sortedFixed.length}) exceed maximum allowed ICT periods (${effMaxPeriods}).`
            );
        }

        for (let i = 0; i < sortedFixed.length; i++) {
            const fp = sortedFixed[i];
            if (!fp.startDate || !fp.endDate || fp.startDate > fp.endDate) {
                reasons.push('Invalid Fixed ICT period date range.');
                continue;
            }
            if (fp.startDate < startDate || fp.endDate > endDate) {
                reasons.push(
                    `Fixed ICT period [${fp.startDate} to ${fp.endDate}] is outside the selected date range (${startDate} to ${endDate}).`
                );
                continue;
            }
            const fpLen = diffCalendarDays(fp.startDate, fp.endDate) + 1;
            if (fpLen < Math.max(1, ict.minPeriodDuration)) {
                reasons.push(
                    `Fixed ICT period [${fp.startDate} to ${fp.endDate}] duration (${fpLen}d) is shorter than minimum ICT period duration (${ict.minPeriodDuration}d).`
                );
            }
            if (ict.maxPeriodDuration !== null && fpLen > ict.maxPeriodDuration) {
                reasons.push(
                    `Fixed ICT period [${fp.startDate} to ${fp.endDate}] duration (${fpLen}d) exceeds maximum ICT period duration (${ict.maxPeriodDuration}d).`
                );
            }

            if (i > 0) {
                const prev = sortedFixed[i - 1];
                if (fp.startDate <= prev.endDate) {
                    reasons.push(
                        `Fixed ICT periods [${prev.startDate} to ${prev.endDate}] and [${fp.startDate} to ${fp.endDate}] overlap.`
                    );
                } else {
                    const calGap = diffCalendarDays(prev.endDate, fp.startDate) - 1;
                    if (calGap < Math.max(1, ict.minCalendarDaysBetweenICTPeriods)) {
                        reasons.push(
                            `Fixed ICT periods [${prev.startDate} to ${prev.endDate}] and [${fp.startDate} to ${fp.endDate}] violate minimum ICT period spacing (${calGap} < ${ict.minCalendarDaysBetweenICTPeriods} calendar days).`
                        );
                    }
                }
            }

            for (const d of days) {
                if (d.date < fp.startDate || d.date > fp.endDate) continue;
                fixedICTDateSet.add(d.date);
                if (blackoutSet.has(d.date) || isDateInProhibitedRange(d.date, rules.restrictions)) {
                    reasons.push(
                        `Conflicting restriction: ${d.date} is in both a Fixed ICT period and a Prohibited date range.`
                    );
                }
                if (requiredEligibleSet.has(d.date) || rules.restrictions.requiredPTODates.includes(d.date)) {
                    reasons.push(
                        `Conflicting restriction: ${d.date} is marked as both Fixed ICT and Required PTO.`
                    );
                }
            }
        }

        if (fixedICTDateSet.size > availableICT) {
            reasons.push(
                `Fixed ICT periods consume ${fixedICTDateSet.size} calendar days, exceeding available ICT quota (${availableICT}).`
            );
        }

        const remainingWorkingForPTO = allowedWorkingDays.filter(
            d => !fixedICTDateSet.has(d.date)
        );
        const minPTOReq = rules.allocation.allowUnusedPTO
            ? rules.allocation.minPTOToAllocate
            : availablePTO;
        if (minPTOReq > remainingWorkingForPTO.length) {
            reasons.push(
                `Required PTO allocation (${minPTOReq}d) exceeds eligible working days remaining after ICT (${remainingWorkingForPTO.length}d).`
            );
        }

        if (reasons.length === 0) {
            const candidateSchedules = generateCandidateICTSchedules(days, input);
            if (candidateSchedules.length === 0) {
                reasons.push(
                    'Infeasible ICT configuration: cannot satisfy ICT quota, period duration, period count, and spacing constraints within the selected date range.'
                );
            }
        }
    }

    return {
        feasible: reasons.length === 0,
        reasons,
        availablePTO,
        usableCreditedOILCount,
        effectiveAvailableLeave,
        requiredEligibleDates,
        availableICT,
        fixedICTDates: Array.from(fixedICTDateSet).sort()
    };
}

/**
 * Checks whether two candidate break intervals [a1, b1] and [a2, b2] (with b1 < a2)
 * satisfy the break spacing rules.
 * Spacing is measured strictly from the end of Break 1 to the start of Break 2.
 */
export function areIntervalsCompatible(
    first: CandidateBreakInterval,
    second: CandidateBreakInterval,
    rules: SharedOptimizationRules
): boolean {
    if (first.workEndIdx >= second.workStartIdx) {
        return false;
    }

    // Must have at least 1 non-PTO working day between two distinct working-day intervals
    // otherwise they would merge into a single continuous break!
    const workingDaysBetween = second.workStartIdx - first.workEndIdx - 1;
    if (workingDaysBetween < 1) {
        return false;
    }

    const minWorkSpacing = Math.max(1, rules.distribution.minWorkingDaysBetweenBreaks);
    if (workingDaysBetween < minWorkSpacing) {
        return false;
    }

    if (
        rules.distribution.minCalendarDaysBetweenBreaks !== null &&
        rules.distribution.minCalendarDaysBetweenBreaks > 0
    ) {
        const calendarDaysBetween = second.calStartIdx - first.calEndIdx - 1;
        if (calendarDaysBetween < rules.distribution.minCalendarDaysBetweenBreaks) {
            return false;
        }
    }

    return true;
}

/**
 * Computes spacing between consecutive breaks in a given list of breaks.
 * Spacing is measured from the end of break i to the beginning of break i+1.
 */
export function computeBreakSpacings(
    breaks: BreakDetail[],
    calendarDays: CalendarDay[]
): Array<{
    fromBreak: BreakDetail;
    toBreak: BreakDetail;
    workingDaysBetween: number;
    calendarDaysBetween: number;
    involvesPTO: boolean;
}> {
    const spacings: Array<{
        fromBreak: BreakDetail;
        toBreak: BreakDetail;
        workingDaysBetween: number;
        calendarDaysBetween: number;
        involvesPTO: boolean;
    }> = [];

    for (let i = 0; i < breaks.length - 1; i++) {
        const b1 = breaks[i];
        const b2 = breaks[i + 1];
        const calendarDaysBetween = b2.startIndex - b1.endIndex - 1;
        let workingDaysBetween = 0;
        for (let idx = b1.endIndex + 1; idx < b2.startIndex; idx++) {
            if (calendarDays[idx].isEligibleWorkingDay) {
                workingDaysBetween++;
            }
        }
        spacings.push({
            fromBreak: b1,
            toBreak: b2,
            workingDaysBetween,
            calendarDaysBetween,
            involvesPTO: b1.ptoUsed > 0 && b2.ptoUsed > 0
        });
    }

    return spacings;
}

/**
 * Checks whether a candidate set of PTO dates (and optional ICT dates) satisfies all local and global hard constraints.
 */
export function isAllocationHardValid(
    calendarDays: CalendarDay[],
    ptoDates: Iterable<string>,
    input: SharedOptimizationInput,
    ictDates?: Iterable<string>
): boolean {
    const ptoSet = new Set(ptoDates);
    const ictSet = new Set(ictDates ?? []);
    const { rules, ptoAllowance, publicHolidays } = input;
    const availablePTO = Math.max(0, ptoAllowance - rules.allocation.reservePTODays);
    const { usableCreditedOILCount } = computeUsableCreditedOIL(
        calendarDays,
        rules,
        publicHolidays,
        ictSet
    );
    const effectiveAvailableLeave = availablePTO + usableCreditedOILCount;

    const { regularPTODates } = partitionLeaveIntoOffInLieuAndPTO(
        ptoSet,
        publicHolidays,
        rules.saturdayHolidays
    );

    if (rules.allocation.reservePTODays > ptoAllowance) return false;
    if (ptoSet.size > effectiveAvailableLeave) return false;
    if (regularPTODates.length > availablePTO) return false;
    if (ptoSet.size < rules.allocation.minPTOToAllocate) return false;
    if (!rules.allocation.allowUnusedPTO && ptoSet.size !== effectiveAvailableLeave) return false;

    const dayMap = new Map<string, CalendarDay>();
    for (const d of calendarDays) dayMap.set(d.date, d);

    // Every allocated PTO date must be an allowed eligible working day in range and not overlap ICT
    for (const dStr of ptoSet) {
        if (ictSet.has(dStr)) return false;
        const day = dayMap.get(dStr);
        if (!day || !isWorkingDayAllowedForPTO(day, rules, ictSet)) {
            return false;
        }
    }

    // Required PTO dates and ranges
    const blackoutSet = new Set(rules.restrictions.blackoutDates);
    for (const reqStr of rules.restrictions.requiredPTODates) {
        if (
            blackoutSet.has(reqStr) ||
            isDateInProhibitedRange(reqStr, rules.restrictions) ||
            ictSet.has(reqStr)
        ) {
            return false;
        }
        const day = dayMap.get(reqStr);
        if (!day || !day.isEligibleWorkingDay) {
            return false;
        }
        if (!ptoSet.has(reqStr)) {
            return false;
        }
    }

    for (const reqRange of rules.restrictions.requiredDateRanges ?? []) {
        if (
            !reqRange.startDate ||
            !reqRange.endDate ||
            reqRange.startDate > reqRange.endDate ||
            reqRange.startDate < input.startDate ||
            reqRange.endDate > input.endDate
        ) {
            return false;
        }
        let eligibleInRange = 0;
        for (const d of calendarDays) {
            if (d.date < reqRange.startDate || d.date > reqRange.endDate) continue;
            if (
                blackoutSet.has(d.date) ||
                isDateInProhibitedRange(d.date, rules.restrictions) ||
                ictSet.has(d.date)
            ) {
                return false;
            }
            if (d.isEligibleWorkingDay) {
                eligibleInRange++;
                if (!ptoSet.has(d.date)) {
                    return false;
                }
            }
        }
        if (eligibleInRange === 0) {
            return false;
        }
    }

    // Validate ICT constraints when ICT is enabled (or if any ICT dates are provided)
    const ict = rules.ict;
    if (ict?.enabled) {
        if (ict.reserveICTDays > ict.annualICTQuota) return false;
        const availableICT = Math.max(0, ict.annualICTQuota - ict.reserveICTDays);
        if (ictSet.size > availableICT) return false;
        if (ictSet.size < ict.minICTDaysToAllocate) return false;
        if (!ict.allowUnusedICTQuota && ictSet.size !== availableICT) return false;

        for (const ictDateStr of ictSet) {
            const d = dayMap.get(ictDateStr);
            if (!d) return false;
            if (blackoutSet.has(ictDateStr) || isDateInProhibitedRange(ictDateStr, rules.restrictions)) {
                return false;
            }
            if (d.isRequiredPTO || ptoSet.has(ictDateStr)) {
                return false;
            }
        }

        // Fixed ICT periods must be respected and valid
        const sortedFixed = [...ict.fixedICTPeriods].sort((a, b) =>
            a.startDate.localeCompare(b.startDate)
        );
        for (let i = 0; i < sortedFixed.length; i++) {
            const fp = sortedFixed[i];
            if (
                !fp.startDate ||
                !fp.endDate ||
                fp.startDate > fp.endDate ||
                fp.startDate < input.startDate ||
                fp.endDate > input.endDate
            ) {
                return false;
            }
            if (i > 0 && fp.startDate <= sortedFixed[i - 1].endDate) {
                return false;
            }
            for (const d of calendarDays) {
                if (d.date >= fp.startDate && d.date <= fp.endDate) {
                    if (!ictSet.has(d.date)) return false;
                }
            }
        }

        const ictPeriods = extractICTPeriods(calendarDays, ictSet, ict.fixedICTPeriods);
        if (ictPeriods.length < ict.minNumberOfICTPeriods) return false;
        if (!ict.allowMultipleICTPeriods && ictPeriods.length > 1) return false;
        if (
            ict.maxNumberOfICTPeriods !== null &&
            ictPeriods.length > ict.maxNumberOfICTPeriods
        ) {
            return false;
        }

        const minPeriodLen = Math.max(1, ict.minPeriodDuration);
        for (const p of ictPeriods) {
            if (p.duration < minPeriodLen) return false;
            if (ict.maxPeriodDuration !== null && p.duration > ict.maxPeriodDuration) {
                return false;
            }
        }

        const minICTSpacing = Math.max(1, ict.minCalendarDaysBetweenICTPeriods);
        for (let i = 0; i < ictPeriods.length - 1; i++) {
            const calBetween = ictPeriods[i + 1].startIndex - ictPeriods[i].endIndex - 1;
            if (calBetween < minICTSpacing) return false;
        }
    } else if (ictSet.size > 0) {
        return false;
    }

    // Max consecutive PTO working days
    if (rules.allocation.maxConsecutivePTOWorkingDays !== null) {
        const maxRun = getMaxConsecutivePTORun(calendarDays, ptoSet, ictSet);
        if (maxRun > rules.allocation.maxConsecutivePTOWorkingDays) {
            return false;
        }
    }

    // Analyze breaks for spacing and counts
    const { activeBreaks, qualifyingBreaks, categoryCounts } = analyzeBreaks(
        calendarDays,
        ptoSet,
        rules.breakDuration,
        ictSet
    );

    const spacings = computeBreakSpacings(activeBreaks, calendarDays);
    for (const sp of spacings) {
        if (!sp.involvesPTO) continue;
        if (sp.workingDaysBetween < rules.distribution.minWorkingDaysBetweenBreaks) {
            return false;
        }
        if (
            rules.distribution.minCalendarDaysBetweenBreaks !== null &&
            rules.distribution.minCalendarDaysBetweenBreaks > 0 &&
            sp.calendarDaysBetween < rules.distribution.minCalendarDaysBetweenBreaks
        ) {
            return false;
        }
    }

    if (qualifyingBreaks.length < rules.distribution.minNumberOfBreaks) {
        return false;
    }
    if (
        rules.distribution.maxNumberOfBreaks !== null &&
        qualifyingBreaks.length > rules.distribution.maxNumberOfBreaks
    ) {
        return false;
    }

    for (const catKey of ['short', 'medium', 'long', 'extended'] as const) {
        const rule = rules.breakDuration[catKey];
        if (!rule.enabled) continue;
        const count = categoryCounts[catKey];
        if (count < rule.minCount) return false;
        if (rule.maxCount !== null && count > rule.maxCount) return false;
    }

    return true;
}

export interface SuggestedBreakPermutation {
    id: string;
    label: string;
    counts: BreakCategoryCounts;
    totalTargetBreaks: number;
    minCalendarDaysInTargets: number;
    estimatedPTOForTargets: number;
    estimatedWeekendAndHolidayDays: number;
    flexibleRemainingPTO: number;
}

/**
 * Generates feasible, user-selectable break permutations for the current total leave pool
 * (PTO slider + credited Off-in-Lieu) and custom Short / Medium / Long / Extended break definitions,
 * factoring in weekends and Singapore public holidays on the 2027 calendar.
 */
export function generateSuggestedBreakPermutations(
    calendarDays: CalendarDay[],
    totalLeavePool: number,
    rules: SharedOptimizationRules
): SuggestedBreakPermutation[] {
    if (totalLeavePool <= 0 || calendarDays.length === 0) {
        return [];
    }

    const dShort = Math.max(1, rules.breakDuration.short.minDuration);
    const dMed = Math.max(dShort + 1, rules.breakDuration.medium.minDuration);
    const dLong = Math.max(dMed + 1, rules.breakDuration.long.minDuration);
    const dExt = Math.max(dLong + 1, rules.breakDuration.extended.minDuration);

    // Estimate realistic PTO cost of a break of D calendar days when aligned with weekends & public holidays
    const estimateBreakPTO = (calDays: number): { pto: number; freeDays: number } => {
        const fullWeeks = Math.floor(calDays / 7);
        const rem = calDays % 7;
        // A break starting on Saturday spans 2 weekend days per full week plus up to 2 trailing weekend days
        const weekendDays = fullWeeks * 2 + Math.min(2, rem);
        // Holiday-bridged breaks in 2027 typically include 1 public holiday (or up to 2 on major holiday weeks)
        const holidayDays = calDays >= 4 ? 1 : 0;
        const freeDays = Math.min(calDays - 1, weekendDays + holidayDays);
        const pto = Math.max(1, calDays - freeDays);
        return { pto, freeDays };
    };

    const costExt = estimateBreakPTO(dExt);
    const costLong = estimateBreakPTO(dLong);
    const costMed = estimateBreakPTO(dMed);
    const costShort = estimateBreakPTO(dShort);

    // Candidate permutation templates (extended, long, medium, short) ordered to offer diverse choices
    const candidateTuples: BreakCategoryCounts[] = [
        // 1. Extended + Short (e.g., 1 Extended (14d) + 1 Short (4d))
        { extended: 1, long: 0, medium: 0, short: 1 },
        // 2. Extended + Medium + Short
        { extended: 1, long: 0, medium: 1, short: 1 },
        // 3. Extended + 2 Short
        { extended: 1, long: 0, medium: 0, short: 2 },
        // 4. Two Extended breaks
        { extended: 2, long: 0, medium: 0, short: 0 },
        // 5. Extended + Long
        { extended: 1, long: 1, medium: 0, short: 0 },
        // 6. Long + Medium + Short
        { extended: 0, long: 1, medium: 1, short: 1 },
        // 7. Long + 2 Short
        { extended: 0, long: 1, medium: 0, short: 2 },
        // 8. Two Long + 1 Short
        { extended: 0, long: 2, medium: 0, short: 1 },
        // 9. Two Medium + 2 Short
        { extended: 0, long: 0, medium: 2, short: 2 },
        // 10. 1 Medium + 2 Short
        { extended: 0, long: 0, medium: 1, short: 2 },
        // 11. 1 Medium + 1 Short
        { extended: 0, long: 0, medium: 1, short: 1 },
        // 12. Frequent Short Long-Weekend Breaks
        {
            extended: 0,
            long: 0,
            medium: 0,
            short: Math.max(1, Math.min(4, Math.floor(totalLeavePool / Math.max(1, costShort.pto))))
        }
    ];

    const seenIds = new Set<string>();
    const results: SuggestedBreakPermutation[] = [];

    for (const c of candidateTuples) {
        const totalBreaks = c.extended + c.long + c.medium + c.short;
        if (totalBreaks <= 0 || totalBreaks > 6) continue;

        const id = `${c.extended}_${c.long}_${c.medium}_${c.short}`;
        if (seenIds.has(id)) continue;

        const estPTO =
            c.extended * costExt.pto +
            c.long * costLong.pto +
            c.medium * costMed.pto +
            c.short * costShort.pto;

        // Ensure the target permutation fits comfortably within the user's PTO + Off-in-Lieu pool
        if (estPTO > totalLeavePool) continue;

        const estFree =
            c.extended * costExt.freeDays +
            c.long * costLong.freeDays +
            c.medium * costMed.freeDays +
            c.short * costShort.freeDays;

        const minCalDays =
            c.extended * dExt + c.long * dLong + c.medium * dMed + c.short * dShort;

        const parts: string[] = [];
        if (c.extended > 0) {
            parts.push(
                `${c.extended} Extended break${c.extended > 1 ? 's' : ''} (${dExt}d)`
            );
        }
        if (c.long > 0) {
            parts.push(`${c.long} Long break${c.long > 1 ? 's' : ''} (${dLong}d)`);
        }
        if (c.medium > 0) {
            parts.push(`${c.medium} Medium break${c.medium > 1 ? 's' : ''} (${dMed}d)`);
        }
        if (c.short > 0) {
            parts.push(`${c.short} Short break${c.short > 1 ? 's' : ''} (${dShort}d)`);
        }

        seenIds.add(id);
        results.push({
            id,
            label: parts.join(' + '),
            counts: c,
            totalTargetBreaks: totalBreaks,
            minCalendarDaysInTargets: minCalDays,
            estimatedPTOForTargets: estPTO,
            estimatedWeekendAndHolidayDays: estFree,
            flexibleRemainingPTO: Math.max(0, totalLeavePool - estPTO)
        });

        if (results.length >= 6) break;
    }

    return results;
}

/**
 * Solves for an optimal valid PTO allocation when break category counts (e.g. from a selected break permutation)
 * or global break count bounds are active.
 * Locks in mutually compatible intervals for each required break category (from longest duration to shortest)
 * and uses exact dynamic programming over the remaining unblocked working days to pack the remaining PTO budget.
 */
export function solveCategoryConstrainedIntervals(
    calendarDays: CalendarDay[],
    input: SharedOptimizationInput,
    selectedICTDates: string[] = [],
    enableLexicographic = true
): string[] | null {
    const { rules, ptoAllowance, publicHolidays } = input;
    const availableRegularPTO = Math.max(0, ptoAllowance - rules.allocation.reservePTODays);
    const { usableCreditedOILCount } = computeUsableCreditedOIL(
        calendarDays,
        rules,
        publicHolidays,
        selectedICTDates
    );
    const B = availableRegularPTO + usableCreditedOILCount;
    const minPTORequired = rules.allocation.allowUnusedPTO
        ? rules.allocation.minPTOToAllocate
        : B;

    const { workingDays, intervals: rawIntervals } = generateCandidateBreakIntervals(
        calendarDays,
        rules,
        B,
        selectedICTDates
    );
    const M = workingDays.length;
    if (M === 0 || B === 0) {
        return isAllocationHardValid(calendarDays, [], input, selectedICTDates) ? [] : null;
    }

    const minWorkSpacing = Math.max(1, rules.distribution.minWorkingDaysBetweenBreaks);
    const requiredWorkIndices = workingDays
        .filter(w => w.isRequiredPTO)
        .map(w => w.workingDayIndex);

    // Filter out intervals that violate spacing against required PTO working days
    const validIntervals: CandidateBreakInterval[] = [];
    for (const iv of rawIntervals) {
        let conflict = false;
        for (const rIdx of requiredWorkIndices) {
            if (rIdx >= iv.workStartIdx && rIdx <= iv.workEndIdx) continue;
            const dist =
                rIdx < iv.workStartIdx ? iv.workStartIdx - rIdx - 1 : rIdx - iv.workEndIdx - 1;
            if (dist < minWorkSpacing) {
                conflict = true;
                break;
            }
        }
        if (!conflict) {
            validIntervals.push({ ...iv, id: validIntervals.length });
        }
    }

    const zeroAnalysis = analyzeBreaks(
        calendarDays,
        [],
        rules.breakDuration,
        selectedICTDates
    );

    const catOrder: BreakCategoryName[] = ['extended', 'long', 'medium', 'short'];
    const neededByCat: Record<BreakCategoryName, number> = {
        extended: rules.breakDuration.extended.enabled
            ? Math.max(
                  0,
                  rules.breakDuration.extended.minCount - zeroAnalysis.categoryCounts.extended
              )
            : 0,
        long: rules.breakDuration.long.enabled
            ? Math.max(0, rules.breakDuration.long.minCount - zeroAnalysis.categoryCounts.long)
            : 0,
        medium: rules.breakDuration.medium.enabled
            ? Math.max(
                  0,
                  rules.breakDuration.medium.minCount - zeroAnalysis.categoryCounts.medium
              )
            : 0,
        short: rules.breakDuration.short.enabled
            ? Math.max(0, rules.breakDuration.short.minCount - zeroAnalysis.categoryCounts.short)
            : 0
    };

    const totalCalDays = calendarDays.length;
    const weights = validIntervals.map(iv =>
        computeIntervalObjectiveWeight(iv, rules, totalCalDays, enableLexicographic)
    );

    // Group candidate intervals by primaryCategory, sorted by efficiency & objective weight
    const candidatesByCat: Record<BreakCategoryName, CandidateBreakInterval[]> = {
        extended: [],
        long: [],
        medium: [],
        short: []
    };

    for (const iv of validIntervals) {
        if (iv.primaryCategory !== 'Uncategorized') {
            candidatesByCat[iv.primaryCategory].push(iv);
        }
    }

    for (const cat of catOrder) {
        candidatesByCat[cat].sort((a, b) => {
            // Prefer intervals that cover required PTO working days first, then lowest PTO cost for that category, then highest calDuration
            if (b.coversRequiredCount !== a.coversRequiredCount) {
                return b.coversRequiredCount - a.coversRequiredCount;
            }
            const effA = a.calDuration / Math.max(1, a.ptoCost);
            const effB = b.calDuration / Math.max(1, b.ptoCost);
            if (Math.abs(effB - effA) > 0.15) return effB - effA;
            if (a.ptoCost !== b.ptoCost) return a.ptoCost - b.ptoCost;
            return weights[b.id] - weights[a.id];
        });
    }

    const areAllPairwiseCompatible = (list: CandidateBreakInterval[]): boolean => {
        for (let i = 0; i < list.length; i++) {
            for (let j = i + 1; j < list.length; j++) {
                const a = list[i];
                const b = list[j];
                const ok =
                    a.workEndIdx < b.workStartIdx
                        ? areIntervalsCompatible(a, b, rules)
                        : b.workEndIdx < a.workStartIdx
                          ? areIntervalsCompatible(b, a, rules)
                          : false;
                if (!ok) return false;
            }
        }
        return true;
    };

    // Build required category slot list, e.g. ['extended', 'short']
    const requiredSlots: BreakCategoryName[] = [];
    for (const cat of catOrder) {
        for (let k = 0; k < neededByCat[cat]; k++) {
            requiredSlots.push(cat);
        }
    }

    // Collect up to 16 diverse, valid seed combinations satisfying all requiredSlots
    const seedCombinations: CandidateBreakInterval[][] = [];
    const currentSeed: CandidateBreakInterval[] = [];

    const findSeeds = (slotIdx: number, usedPTO: number, lastIdByCat: Record<BreakCategoryName, number>) => {
        if (seedCombinations.length >= 16) return;
        if (slotIdx >= requiredSlots.length) {
            seedCombinations.push([...currentSeed]);
            return;
        }
        const cat = requiredSlots[slotIdx];
        const pool = candidatesByCat[cat];
        const limit = Math.min(pool.length, 18);

        for (let i = 0; i < limit; i++) {
            const iv = pool[i];
            if (slotIdx > 0 && requiredSlots[slotIdx - 1] === cat && iv.id <= lastIdByCat[cat]) {
                continue;
            }
            if (usedPTO + iv.ptoCost > B) continue;
            currentSeed.push(iv);
            if (areAllPairwiseCompatible(currentSeed)) {
                const prevLast = lastIdByCat[cat];
                lastIdByCat[cat] = iv.id;
                findSeeds(slotIdx + 1, usedPTO + iv.ptoCost, lastIdByCat);
                lastIdByCat[cat] = prevLast;
            }
            currentSeed.pop();
            if (seedCombinations.length >= 16) return;
        }
    };

    findSeeds(0, 0, { extended: -1, long: -1, medium: -1, short: -1 });

    if (seedCombinations.length === 0) {
        return null;
    }

    const isRequiredWorkDay = new Uint8Array(M);
    for (const rIdx of requiredWorkIndices) isRequiredWorkDay[rIdx] = 1;

    const intervalsByStart: CandidateBreakInterval[][] = Array.from({ length: M }, () => []);
    for (const iv of validIntervals) {
        intervalsByStart[iv.workStartIdx].push(iv);
    }

    let bestDates: string[] | null = null;
    let bestEval = evaluateObjective(calendarDays, [], input, enableLexicographic, selectedICTDates);

    // For each seed combination, pack the remaining PTO budget across compatible intervals using suffix DP
    for (const seed of seedCombinations) {
        const seedCost = seed.reduce((s, iv) => s + iv.ptoCost, 0);
        const remB = B - seedCost;

        // Identify which intervals in validIntervals are compatible with every interval in `seed`
        const isCompatibleWithSeed = new Uint8Array(validIntervals.length);
        for (const iv of validIntervals) {
            let ok = true;
            for (const sIv of seed) {
                const compat =
                    iv.workEndIdx < sIv.workStartIdx
                        ? areIntervalsCompatible(iv, sIv, rules)
                        : sIv.workEndIdx < iv.workStartIdx
                          ? areIntervalsCompatible(sIv, iv, rules)
                          : false;
                if (!compat) {
                    ok = false;
                    break;
                }
            }
            // Check category maxCount if applicable
            if (ok && iv.primaryCategory !== 'Uncategorized') {
                const catRule = rules.breakDuration[iv.primaryCategory];
                if (catRule.enabled && catRule.maxCount !== null) {
                    const seedCatCount =
                        zeroAnalysis.categoryCounts[iv.primaryCategory] +
                        seed.filter(s => s.primaryCategory === iv.primaryCategory).length;
                    if (seedCatCount + 1 > catRule.maxCount) {
                        ok = false;
                    }
                }
            }
            if (ok) isCompatibleWithSeed[iv.id] = 1;
        }

        // Mark required working days already covered by `seed`
        const coveredRequired = new Uint8Array(M);
        const occupiedBySeed = new Uint8Array(M);
        for (const sIv of seed) {
            for (let w = sIv.workStartIdx; w <= sIv.workEndIdx; w++) {
                occupiedBySeed[w] = 1;
                if (isRequiredWorkDay[w] === 1) coveredRequired[w] = 1;
            }
        }

        const NEG_INF = -1e15;
        const U: Float64Array[] = Array.from({ length: M + 1 }, () => {
            const arr = new Float64Array(remB + 1);
            arr.fill(NEG_INF);
            return arr;
        });
        const choiceIv: Int32Array[] = Array.from({ length: M + 1 }, () => {
            const arr = new Int32Array(remB + 1);
            arr.fill(-1);
            return arr;
        });

        for (let p = 0; p <= remB; p++) {
            const totalUsed = seedCost + (remB - p);
            if (totalUsed >= minPTORequired) {
                U[M][p] = 0;
            }
        }

        for (let w = M - 1; w >= 0; w--) {
            const mustCoverW = isRequiredWorkDay[w] === 1 && coveredRequired[w] === 0;
            const startsHere = intervalsByStart[w];

            for (let p = 0; p <= remB; p++) {
                let bestVal = mustCoverW ? NEG_INF : U[w + 1][p];
                let bestId = -1;

                if (occupiedBySeed[w] === 0) {
                    for (let i = 0; i < startsHere.length; i++) {
                        const iv = startsHere[i];
                        if (isCompatibleWithSeed[iv.id] === 0 || iv.ptoCost > p) continue;

                        let nextW = Math.min(M, iv.workEndIdx + 1 + minWorkSpacing);
                        if (
                            rules.distribution.minCalendarDaysBetweenBreaks !== null &&
                            rules.distribution.minCalendarDaysBetweenBreaks > 0
                        ) {
                            const minNextCal =
                                iv.calEndIdx + 1 + rules.distribution.minCalendarDaysBetweenBreaks;
                            while (nextW < M) {
                                const candCalStart =
                                    nextW === 0 ? 0 : workingDays[nextW - 1].index + 1;
                                if (candCalStart >= minNextCal) break;
                                nextW++;
                            }
                        }

                        let skipsUncoveredReq = false;
                        for (let k = iv.workEndIdx + 1; k < nextW && k < M; k++) {
                            if (isRequiredWorkDay[k] === 1 && coveredRequired[k] === 0) {
                                skipsUncoveredReq = true;
                                break;
                            }
                        }
                        if (skipsUncoveredReq) continue;

                        const subVal = U[nextW][p - iv.ptoCost];
                        if (subVal > NEG_INF / 2) {
                            const candVal = weights[iv.id] + subVal;
                            if (candVal > bestVal) {
                                bestVal = candVal;
                                bestId = iv.id;
                            }
                        }
                    }
                }

                U[w][p] = bestVal;
                choiceIv[w][p] = bestId;
            }
        }

        for (let pInit = remB; pInit >= Math.max(0, minPTORequired - seedCost); pInit--) {
            if (U[0][pInit] <= NEG_INF / 2) continue;
            const dates: string[] = [];
            for (const sIv of seed) {
                dates.push(...sIv.ptoDates);
            }
            let w = 0;
            let p = pInit;
            while (w < M && p >= 0) {
                const id = choiceIv[w][p];
                if (id === -1) {
                    w++;
                } else {
                    const iv = validIntervals[id];
                    dates.push(...iv.ptoDates);
                    p -= iv.ptoCost;
                    let nextW = Math.min(M, iv.workEndIdx + 1 + minWorkSpacing);
                    if (
                        rules.distribution.minCalendarDaysBetweenBreaks !== null &&
                        rules.distribution.minCalendarDaysBetweenBreaks > 0
                    ) {
                        const minNextCal =
                            iv.calEndIdx + 1 + rules.distribution.minCalendarDaysBetweenBreaks;
                        while (nextW < M) {
                            const candCalStart =
                                nextW === 0 ? 0 : workingDays[nextW - 1].index + 1;
                            if (candCalStart >= minNextCal) break;
                            nextW++;
                        }
                    }
                    w = nextW;
                }
            }

            if (isAllocationHardValid(calendarDays, dates, input, selectedICTDates)) {
                const ev = evaluateObjective(
                    calendarDays,
                    dates,
                    input,
                    enableLexicographic,
                    selectedICTDates
                );
                if (bestDates === null || compareEvaluations(ev, bestEval, enableLexicographic) > 0) {
                    bestDates = dates.sort();
                    bestEval = ev;
                }
            }
        }
    }

    return bestDates;
}
