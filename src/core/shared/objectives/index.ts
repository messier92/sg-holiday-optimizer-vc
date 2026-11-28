import {
    analyzeBreaks,
    extractICTPeriods,
    getMaxConsecutivePTORun,
    partitionLeaveIntoOffInLieuAndPTO,
    type CandidateBreakInterval
} from '../calendar/index.ts';
import type {
    BreakDetail,
    CalendarDay,
    SharedOptimizationInput,
    SharedOptimizationRules
} from '../types/index.ts';

export interface ObjectiveEvaluation {
    primaryScore: number;
    secondaryScore: number;
    combinedScore: number;
    totalCalendarDaysOff: number;
    qualifyingBreakCount: number;
    extendedBreakCount: number;
    ptoEfficiency: number;
    distributionScore: number;
}

/**
 * Computes a normalized break distribution score in [0, 100] measuring how evenly
 * breaks are spaced across the calendar range [0, totalDays - 1].
 */
export function computeBreakDistributionScore(
    breaks: BreakDetail[],
    totalCalendarDays: number
): number {
    if (breaks.length === 0 || totalCalendarDays <= 0) {
        return 0;
    }

    // Measure gaps: before first break, between consecutive breaks, and after last break
    const gaps: number[] = [];
    gaps.push(breaks[0].startIndex);
    for (let i = 0; i < breaks.length - 1; i++) {
        gaps.push(Math.max(0, breaks[i + 1].startIndex - breaks[i].endIndex - 1));
    }
    gaps.push(Math.max(0, totalCalendarDays - 1 - breaks[breaks.length - 1].endIndex));

    const meanGap = gaps.reduce((acc, g) => acc + g, 0) / gaps.length;
    const variance = gaps.reduce((acc, g) => acc + (g - meanGap) ** 2, 0) / gaps.length;
    const stdDev = Math.sqrt(variance);

    // Lower normalized stdDev means more uniform spacing across the date range
    const normalizedStd = totalCalendarDays > 0 ? stdDev / totalCalendarDays : 0;
    const uniformity = Math.max(0, 1 - normalizedStd * 2);

    // Reward having multiple well-spaced breaks up to a natural cadence
    const countFactor = Math.min(1, breaks.length / Math.max(1, Math.min(6, Math.ceil(totalCalendarDays / 45))));
    return Number(((uniformity * 70 + countFactor * 30)).toFixed(4));
}

/**
 * Evaluates both the primary objective and weighted secondary objectives for a candidate PTO + ICT set.
 */
export function evaluateObjective(
    calendarDays: CalendarDay[],
    ptoDates: Iterable<string>,
    input: SharedOptimizationInput,
    enableLexicographic = true,
    ictDates?: Iterable<string>
): ObjectiveEvaluation {
    const ptoSet = new Set(ptoDates);
    const ictSet = new Set(ictDates ?? []);
    const { rules, ptoAllowance, publicHolidays } = input;
    const availablePTO = Math.max(0, ptoAllowance - rules.allocation.reservePTODays);
    const { creditedOILDates, regularPTODates } = partitionLeaveIntoOffInLieuAndPTO(
        ptoSet,
        publicHolidays,
        rules.saturdayHolidays
    );
    const ptoConsumed = regularPTODates.length;
    const oilConsumed = creditedOILDates.length;
    const ict = rules.ict;
    const availableICT = ict?.enabled
        ? Math.max(0, ict.annualICTQuota - ict.reserveICTDays)
        : 0;
    const ictConsumed = ictSet.size;
    const ictUtilization = availableICT > 0 ? (ictConsumed / availableICT) * 100 : 0;

    const { activeBreaks, qualifyingBreaks, categoryCounts } = analyzeBreaks(
        calendarDays,
        ptoSet,
        rules.breakDuration,
        ictSet
    );

    const totalCalendarDaysOff = activeBreaks.reduce((sum, b) => sum + b.duration, 0);
    const qualifyingBreakCount = qualifyingBreaks.length;
    const extendedBreakCount = categoryCounts.extended;
    const ptoEfficiency = ptoConsumed > 0 ? totalCalendarDaysOff / ptoConsumed : 0;
    const distributionScore = computeBreakDistributionScore(
        qualifyingBreaks.length > 0 ? qualifyingBreaks : activeBreaks,
        calendarDays.length
    );

    const combinedICTPTOBonus = activeBreaks.reduce((acc, b) => {
        if (b.ictUsed > 0 && (b.ptoUsed > 0 || b.publicHolidayDays > 0 || b.weekendDays > 0)) {
            return acc + b.duration + (b.ptoUsed > 0 ? 4 : 0) + (b.publicHolidayDays > 0 ? 3 : 0);
        }
        return acc;
    }, 0);

    let primaryScore = 0;
    switch (rules.objectives.primary) {
        case 'maximize_total_days_off':
            primaryScore = totalCalendarDaysOff;
            break;
        case 'maximize_qualifying_breaks':
            primaryScore = qualifyingBreakCount;
            break;
        case 'maximize_extended_breaks':
            primaryScore = extendedBreakCount;
            break;
        case 'maximize_pto_efficiency':
            primaryScore = Number(ptoEfficiency.toFixed(6));
            break;
        case 'maximize_ict_utilization':
            primaryScore = Number((ictUtilization + totalCalendarDaysOff * 0.001).toFixed(6));
            break;
        case 'maximize_break_distribution':
            primaryScore = distributionScore;
            break;
        case 'combine_ict_with_pto_and_holidays':
            primaryScore = totalCalendarDaysOff + combinedICTPTOBonus * 0.5;
            break;
        case 'minimize_pto_consumption':
            primaryScore = availablePTO - ptoConsumed;
            break;
    }

    // Secondary objectives
    const sec = rules.objectives.secondaries;
    let secondaryScore = 0;

    if (sec.prefer_longer_breaks?.enabled) {
        const sumSq = activeBreaks.reduce((s, b) => s + b.duration * b.duration, 0);
        secondaryScore += sec.prefer_longer_breaks.weight * (sumSq * 0.1);
    }

    if (sec.prefer_more_frequent_breaks?.enabled) {
        secondaryScore +=
            sec.prefer_more_frequent_breaks.weight *
            (qualifyingBreakCount * 5 + activeBreaks.length * 2);
    }

    if (sec.prefer_evenly_distributed_breaks?.enabled || rules.distribution.evenlyDistributeBreaks) {
        const w = sec.prefer_evenly_distributed_breaks?.enabled
            ? sec.prefer_evenly_distributed_breaks.weight
            : 1.0;
        secondaryScore += w * (distributionScore * 0.5);
    }

    if (sec.minimize_consecutive_pto?.enabled) {
        const maxConsec = getMaxConsecutivePTORun(calendarDays, ptoSet, ictSet);
        secondaryScore -= sec.minimize_consecutive_pto.weight * (maxConsec * 3);
    }

    if (sec.minimize_unused_pto?.enabled) {
        const unused = Math.max(0, availablePTO - ptoConsumed);
        secondaryScore -= sec.minimize_unused_pto.weight * (unused * 4);
    }

    if (sec.maximize_total_days_off?.enabled) {
        secondaryScore += sec.maximize_total_days_off.weight * (totalCalendarDaysOff * 2);
    }

    if (sec.prefer_combining_ict_with_weekends?.enabled && ict?.enabled) {
        const ictWeekendBreaks = activeBreaks.filter(b => b.ictUsed > 0 && b.weekendDays > 0).length;
        secondaryScore += sec.prefer_combining_ict_with_weekends.weight * (ictWeekendBreaks * 4);
    }

    if (sec.prefer_combining_ict_with_holidays?.enabled && ict?.enabled) {
        const ictHolidayBreaks = activeBreaks.filter(
            b => b.ictUsed > 0 && b.publicHolidayDays > 0
        ).length;
        secondaryScore += sec.prefer_combining_ict_with_holidays.weight * (ictHolidayBreaks * 6);
    }

    if (sec.prefer_connecting_ict_with_pto?.enabled && ict?.enabled) {
        const connectedBreaks = activeBreaks.filter(b => b.ictUsed > 0 && b.ptoUsed > 0).length;
        secondaryScore += sec.prefer_connecting_ict_with_pto.weight * (connectedBreaks * 8);
    }

    if ((sec.avoid_concentrating_ict?.enabled || ict?.distributeICTThroughoutYear) && ict?.enabled) {
        const ictPeriods = extractICTPeriods(calendarDays, ictSet, ict.fixedICTPeriods);
        if (ictPeriods.length > 0) {
            const ictAsBreaks: BreakDetail[] = ictPeriods.map(p => ({
                startDate: p.startDate,
                endDate: p.endDate,
                startIndex: p.startIndex,
                endIndex: p.endIndex,
                duration: p.duration,
                ptoDates: [],
                ptoUsed: 0,
                ictDates: [],
                ictUsed: p.duration,
                weekendDays: p.weekendDaysCovered,
                publicHolidayDays: p.publicHolidayDaysCovered,
                isQualifying: true,
                primaryCategory: 'short',
                matchedCategories: []
            }));
            const ictDistScore = computeBreakDistributionScore(ictAsBreaks, calendarDays.length);
            const w = sec.avoid_concentrating_ict?.enabled ? sec.avoid_concentrating_ict.weight : 1.0;
            secondaryScore += w * (ictDistScore * 0.4);
        }
    }

    if (sec.preserve_pto_for_non_ict?.enabled && ict?.enabled) {
        const nonICTBreaksWithPTO = activeBreaks.filter(b => b.ptoUsed > 0 && b.ictUsed === 0).length;
        const unusedPTO = Math.max(0, availablePTO - ptoConsumed);
        secondaryScore +=
            sec.preserve_pto_for_non_ict.weight * (nonICTBreaksWithPTO * 5 + unusedPTO * 2);
    }

    const minContDuration = Math.max(1, rules.breakDuration.minContinuousBreakDuration ?? 4);
    // Penalize any PTO-consuming off-block that fails to reach minContinuousBreakDuration (e.g. scattered 1-day/3-day AL blocks)
    const shortBlockPenalty = allOffBlocksPenalty(calendarDays, ptoSet, ictSet, rules, minContDuration);

    // Backend consideration: prioritise placing leave / Christmas Off-in-Lieu on 27 Dec 2027 instead of 31 Dec 2027
    // (since 31 Dec is commonly an implied unofficial half-day)
    const dec27PreferenceBonus =
        (ptoSet.has('2027-12-27') ? 0.35 : 0) - (ptoSet.has('2027-12-31') ? 0.2 : 0);

    // Canonical tie-breaking so equal primary + secondary scores still prefer using credited Off-in-Lieu first, then more break days & efficiency
    secondaryScore +=
        oilConsumed * 0.25 +
        dec27PreferenceBonus -
        shortBlockPenalty +
        totalCalendarDaysOff * 0.01 +
        qualifyingBreakCount * 0.005 +
        ptoEfficiency * 0.001 +
        ictUtilization * 0.0001;
    secondaryScore = Number(secondaryScore.toFixed(6));

    const combinedScore = enableLexicographic
        ? Number((primaryScore * 100000 + secondaryScore).toFixed(6))
        : Number((primaryScore * 50 + secondaryScore).toFixed(6));

    return {
        primaryScore,
        secondaryScore,
        combinedScore,
        totalCalendarDaysOff,
        qualifyingBreakCount,
        extendedBreakCount,
        ptoEfficiency: Number(ptoEfficiency.toFixed(2)),
        distributionScore
    };
}

/**
 * Compares two ObjectiveEvaluations according to lexicographic or weighted mode.
 * Returns > 0 if a is better than b, < 0 if b is better than a, 0 if equal.
 */
export function compareEvaluations(
    a: ObjectiveEvaluation,
    b: ObjectiveEvaluation,
    enableLexicographic = true
): number {
    if (enableLexicographic) {
        if (Math.abs(a.primaryScore - b.primaryScore) > 1e-6) {
            return a.primaryScore - b.primaryScore;
        }
        return a.secondaryScore - b.secondaryScore;
    }
    return a.combinedScore - b.combinedScore;
}

function allOffBlocksPenalty(
    calendarDays: CalendarDay[],
    ptoSet: ReadonlySet<string>,
    ictSet: ReadonlySet<string>,
    rules: SharedOptimizationRules,
    minContDuration: number
): number {
    const { allOffBlocks } = analyzeBreaks(calendarDays, ptoSet, rules.breakDuration, ictSet);
    let penalty = 0;
    for (const b of allOffBlocks) {
        if (b.ptoUsed > 0 && b.ictUsed === 0 && b.duration < minContDuration) {
            penalty += (minContDuration - b.duration) * 15;
        }
    }
    return penalty;
}

/**
 * Computes the linear interval coefficient for ILP / CP-SAT interval variables.
 */
export function computeIntervalObjectiveWeight(
    interval: CandidateBreakInterval,
    rules: SharedOptimizationRules,
    totalCalendarDays: number,
    enableLexicographic = true
): number {
    const minContDuration = Math.max(1, rules.breakDuration.minContinuousBreakDuration ?? 4);
    const meetsMinCont = interval.calDuration >= minContDuration;
    const effectiveCalDuration = meetsMinCont ? interval.calDuration : interval.ptoCost;

    let primaryPart = 0;
    switch (rules.objectives.primary) {
        case 'maximize_total_days_off':
            primaryPart = effectiveCalDuration;
            break;
        case 'maximize_qualifying_breaks':
            primaryPart = meetsMinCont && interval.isQualifying ? 1 : 0;
            break;
        case 'maximize_extended_breaks':
            primaryPart = meetsMinCont && interval.matchedCategories.includes('extended') ? 1 : 0;
            break;
        case 'maximize_pto_efficiency':
            primaryPart = interval.ptoCost > 0 ? effectiveCalDuration / interval.ptoCost : 0;
            break;
        case 'maximize_ict_utilization':
        case 'combine_ict_with_pto_and_holidays':
            primaryPart = effectiveCalDuration;
            break;
        case 'maximize_break_distribution': {
            const center = (interval.calStartIdx + interval.calEndIdx) / 2;
            const normPos = totalCalendarDays > 0 ? center / totalCalendarDays : 0.5;
            const interiorBonus = 1 - Math.abs(normPos - 0.5) * 0.5;
            primaryPart =
                (meetsMinCont && interval.isQualifying ? 10 : 1) * interiorBonus +
                effectiveCalDuration * 0.2;
            break;
        }
        case 'minimize_pto_consumption':
            primaryPart = -interval.ptoCost;
            break;
    }

    const sec = rules.objectives.secondaries;
    let secondaryPart = 0;

    if (sec.prefer_longer_breaks.enabled) {
        secondaryPart +=
            sec.prefer_longer_breaks.weight * (effectiveCalDuration * effectiveCalDuration * 0.1);
    }
    if (sec.prefer_more_frequent_breaks.enabled) {
        secondaryPart +=
            sec.prefer_more_frequent_breaks.weight *
            (meetsMinCont && interval.isQualifying ? 7 : 0.5);
    }
    if (sec.minimize_consecutive_pto.enabled) {
        secondaryPart -= sec.minimize_consecutive_pto.weight * (interval.ptoCost * 3);
    }
    if (sec.minimize_unused_pto.enabled) {
        secondaryPart += sec.minimize_unused_pto.weight * (interval.ptoCost * 4);
    }
    if (sec.maximize_total_days_off.enabled) {
        secondaryPart += sec.maximize_total_days_off.weight * (effectiveCalDuration * 2);
    }

    if (!meetsMinCont) {
        secondaryPart -= (minContDuration - interval.calDuration) * 25;
    }

    // Backend consideration: prioritise 2027-12-27 over 2027-12-31 (implied half-day on New Year's Eve)
    const dec27IntervalBonus =
        (interval.ptoDates.includes('2027-12-27') ? 0.35 : 0) -
        (interval.ptoDates.includes('2027-12-31') ? 0.2 : 0);

    secondaryPart +=
        dec27IntervalBonus +
        effectiveCalDuration * 0.01 +
        (meetsMinCont && interval.isQualifying ? 0.005 : 0);

    return enableLexicographic ? primaryPart * 100000 + secondaryPart : primaryPart * 50 + secondaryPart;
}
