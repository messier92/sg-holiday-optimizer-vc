import test from 'node:test';
import assert from 'node:assert/strict';

import {
    PUBLIC_HOLIDAYS_2027,
    buildCalendarDays,
    createDefaultAlgorithmConfigs,
    createDefaultRules,
    evaluateObjective,
    generateSampleHolidayCSV,
    generateSuggestedBreakPermutations,
    isAllocationHardValid,
    parseHolidayCSV,
    resolveSaturdayHolidays,
    runAlgorithmById,
    type AlgorithmId,
    type OptimizationResult,
    type PublicHoliday,
    type SharedOptimizationInput
} from '../src/core/index.ts';
import { getMaximizePTO } from '../src/lib/maxleavealgorithm.ts';

const ALL_ALGOS: AlgorithmId[] = ['ilp', 'cpsat', 'dp', 'greedy', 'genetic'];
const EXACT_ALGOS: AlgorithmId[] = ['ilp', 'cpsat', 'dp'];

async function runAllFive(input: SharedOptimizationInput): Promise<Record<AlgorithmId, OptimizationResult>> {
    const configs = createDefaultAlgorithmConfigs();
    // Use compact GA settings in unit tests for fast deterministic execution
    configs.genetic.populationSize = 40;
    configs.genetic.maxGenerations = 80;
    configs.genetic.earlyStoppingGenerations = 20;

    const out = {} as Record<AlgorithmId, OptimizationResult>;
    for (const id of ALL_ALGOS) {
        out[id] = await runAlgorithmById(id, input, configs);
    }
    return out;
}

function assertCommonInvariants(
    result: OptimizationResult,
    input: SharedOptimizationInput
): void {
    const holidaySet = new Set(input.publicHolidays.map(h => h.date));
    const availablePTO = Math.max(0, input.ptoAllowance - input.rules.allocation.reservePTODays);

    // PTO consumption never exceeds available allowance
    assert.ok(
        result.totalPTOConsumed <= availablePTO,
        `${result.algorithmId}: PTO consumed (${result.totalPTOConsumed}) > available (${availablePTO})`
    );
    assert.equal(result.selectedPTODates.length, result.totalPTOConsumed);

    for (const dStr of result.selectedPTODates) {
        // Within date range
        assert.ok(
            dStr >= input.startDate && dStr <= input.endDate,
            `${result.algorithmId}: PTO date ${dStr} outside [${input.startDate}, ${input.endDate}]`
        );

        // Never on weekend
        const [y, m, d] = dStr.split('-').map(Number);
        const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
        assert.ok(
            dow !== 0 && dow !== 6,
            `${result.algorithmId}: PTO date ${dStr} allocated on weekend (day ${dow})`
        );

        // Never on public holiday
        assert.ok(
            !holidaySet.has(dStr),
            `${result.algorithmId}: PTO date ${dStr} allocated on public holiday`
        );
    }

    // If presented as optimal or feasible, all hard constraints MUST be satisfied
    if (result.status === 'optimal' || result.status === 'feasible') {
        assert.equal(
            result.validation.isValid,
            true,
            `${result.algorithmId}: Status is ${result.status} but validation.isValid is false`
        );
    }

    // Heuristic algorithms must never claim exact optimality
    if (result.algorithmId === 'greedy' || result.algorithmId === 'genetic') {
        assert.equal(result.isExactOptimal, false);
        if (result.status !== 'infeasible' && result.status !== 'timeout') {
            assert.equal(result.optimalityGuarantee, 'heuristic');
        }
    }

    // ICT Invariants
    const ict = input.rules.ict;
    const availableICT = ict?.enabled ? Math.max(0, ict.annualICTQuota - ict.reserveICTDays) : 0;
    assert.ok(
        result.totalICTConsumed <= availableICT,
        `${result.algorithmId}: ICT consumed (${result.totalICTConsumed}) > available ICT (${availableICT})`
    );
    assert.equal(result.selectedICTDates.length, result.totalICTConsumed);
    assert.equal(result.ictPeriods.length, result.numberOfICTPeriods);

    const periodSum = result.ictPeriods.reduce((s, p) => s + p.duration, 0);
    assert.equal(
        periodSum,
        result.totalICTConsumed,
        `${result.algorithmId}: sum of ICT period durations (${periodSum}) != totalICTConsumed (${result.totalICTConsumed})`
    );

    const ptoSet = new Set(result.selectedPTODates);
    for (const ictDate of result.selectedICTDates) {
        assert.ok(
            !ptoSet.has(ictDate),
            `${result.algorithmId}: date ${ictDate} allocated as both PTO and ICT`
        );
        assert.ok(
            ictDate >= input.startDate && ictDate <= input.endDate,
            `${result.algorithmId}: ICT date ${ictDate} outside [${input.startDate}, ${input.endDate}]`
        );
    }

    // Component totals reconciliation on every continuous break
    for (const b of result.breaks) {
        assert.equal(
            b.ptoUsed + b.ictUsed + b.weekendDays + b.publicHolidayDays,
            b.duration,
            `${result.algorithmId}: Break [${b.startDate}..${b.endDate}] components (${b.ptoUsed} PTO + ${b.ictUsed} ICT + ${b.weekendDays} Wknd + ${b.publicHolidayDays} PH) != duration (${b.duration})`
        );
    }
}

/**
 * Brute-force exact enumerator for small date ranges (M <= 15 working days)
 * to verify exact optimality of ILP, CP-SAT, and DP.
 */
function bruteForceOptimalScore(input: SharedOptimizationInput): number | null {
    const calDays = buildCalendarDays(
        input.startDate,
        input.endDate,
        input.publicHolidays,
        input.rules.restrictions
    );
    const workingDays = calDays.filter(d => d.isEligibleWorkingDay);
    const M = workingDays.length;
    const totalMasks = 1 << M;

    let bestPrimary: number | null = null;
    for (let mask = 0; mask < totalMasks; mask++) {
        const ptoDates: string[] = [];
        for (let i = 0; i < M; i++) {
            if ((mask & (1 << i)) !== 0) {
                ptoDates.push(workingDays[i].date);
            }
        }
        if (isAllocationHardValid(calDays, ptoDates, input)) {
            const ev = evaluateObjective(calDays, ptoDates, input, true);
            if (bestPrimary === null || ev.primaryScore > bestPrimary) {
                bestPrimary = ev.primaryScore;
            }
        }
    }

    return bestPrimary;
}

test('1. No public holidays (weekends only) + brute-force verification', async () => {
    const input: SharedOptimizationInput = {
        startDate: '2027-06-01',
        endDate: '2027-06-20',
        ptoAllowance: 2,
        publicHolidays: [],
        rules: createDefaultRules()
    };

    const results = await runAllFive(input);
    const bruteBest = bruteForceOptimalScore(input);
    assert.ok(bruteBest !== null);

    for (const id of ALL_ALGOS) {
        assertCommonInvariants(results[id], input);
        assert.ok(results[id].status === 'optimal' || results[id].status === 'feasible');
    }

    for (const id of EXACT_ALGOS) {
        assert.equal(results[id].primaryObjectiveScore, bruteBest);
        assert.equal(results[id].isExactOptimal, true);
    }
});

test('2. Public holidays adjacent to weekends (Good Friday 2027-03-26)', async () => {
    const input: SharedOptimizationInput = {
        startDate: '2027-03-20',
        endDate: '2027-04-04',
        ptoAllowance: 1,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: createDefaultRules()
    };

    const results = await runAllFive(input);
    const bruteBest = bruteForceOptimalScore(input);
    assert.equal(bruteBest, 4); // Good Friday (Fri Mar 26) + Sat + Sun + Thu Mar 25 or Mon Mar 29 = 4 days off

    for (const id of ALL_ALGOS) {
        assertCommonInvariants(results[id], input);
        assert.equal(results[id].totalCalendarDaysOff, 4);
        assert.equal(results[id].totalPTOConsumed, 1);
    }
});

test('3. Consecutive public holidays + week fill', async () => {
    const customHolidays: PublicHoliday[] = [
        { date: '2027-05-17', name: 'Holiday 1 (Mon)' },
        { date: '2027-05-18', name: 'Holiday 2 (Tue)' }
    ];
    const input: SharedOptimizationInput = {
        startDate: '2027-05-15',
        endDate: '2027-05-23',
        ptoAllowance: 3,
        publicHolidays: customHolidays,
        rules: createDefaultRules()
    };

    const results = await runAllFive(input);
    const bruteBest = bruteForceOptimalScore(input);
    assert.equal(bruteBest, 9); // Full 9-day break from Sat May 15 to Sun May 23 using Wed, Thu, Fri

    for (const id of ALL_ALGOS) {
        assertCommonInvariants(results[id], input);
        assert.equal(results[id].totalCalendarDaysOff, 9);
        assert.deepEqual(results[id].selectedPTODates, [
            '2027-05-19',
            '2027-05-20',
            '2027-05-21'
        ]);
    }
});

test('4. PTO allowance of zero', async () => {
    const input: SharedOptimizationInput = {
        startDate: '2027-05-01',
        endDate: '2027-05-31',
        ptoAllowance: 0,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: createDefaultRules()
    };

    const results = await runAllFive(input);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(results[id], input);
        assert.equal(results[id].totalPTOConsumed, 0);
        assert.deepEqual(results[id].selectedPTODates, []);
        assert.equal(results[id].validation.isValid, true);
    }
});

test('5. PTO allowance smaller than required', async () => {
    const rules = createDefaultRules();
    rules.allocation.minPTOToAllocate = 5;

    const input: SharedOptimizationInput = {
        startDate: '2027-05-01',
        endDate: '2027-05-31',
        ptoAllowance: 3,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules
    };

    const results = await runAllFive(input);
    for (const id of ALL_ALGOS) {
        assert.equal(results[id].status, 'infeasible');
        assert.equal(results[id].validation.isValid, false);
        assert.equal(results[id].selectedPTODates.length, 0);
    }
});

test('6. All dates marked as blackout dates', async () => {
    const calDays = buildCalendarDays('2027-06-01', '2027-06-15', PUBLIC_HOLIDAYS_2027);
    const allWorkingDates = calDays.filter(d => d.isEligibleWorkingDay).map(d => d.date);

    // Case 6a: Unused PTO allowed -> valid 0 PTO allocation
    const rulesAllowed = createDefaultRules();
    rulesAllowed.allocation.allowUnusedPTO = true;
    rulesAllowed.restrictions.blackoutDates = allWorkingDates;
    const inputAllowed: SharedOptimizationInput = {
        startDate: '2027-06-01',
        endDate: '2027-06-15',
        ptoAllowance: 4,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: rulesAllowed
    };
    const resAllowed = await runAllFive(inputAllowed);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(resAllowed[id], inputAllowed);
        assert.equal(resAllowed[id].totalPTOConsumed, 0);
    }

    // Case 6b: Minimum PTO required > 0 -> infeasible
    const rulesRequired = createDefaultRules();
    rulesRequired.restrictions.blackoutDates = allWorkingDates;
    rulesRequired.allocation.minPTOToAllocate = 1;
    const inputRequired: SharedOptimizationInput = {
        startDate: '2027-06-01',
        endDate: '2027-06-15',
        ptoAllowance: 4,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: rulesRequired
    };
    const resRequired = await runAllFive(inputRequired);
    for (const id of ALL_ALGOS) {
        assert.equal(resRequired[id].status, 'infeasible');
        assert.equal(resRequired[id].validation.isValid, false);
    }
});

test('7. Conflicting required and prohibited dates', async () => {
    const rules = createDefaultRules();
    rules.restrictions.requiredPTODates = ['2027-05-18'];
    rules.restrictions.blackoutDates = ['2027-05-18'];

    const input: SharedOptimizationInput = {
        startDate: '2027-05-01',
        endDate: '2027-05-31',
        ptoAllowance: 5,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules
    };

    const results = await runAllFive(input);
    for (const id of ALL_ALGOS) {
        assert.equal(results[id].status, 'infeasible');
        assert.equal(results[id].validation.isValid, false);
        assert.equal(results[id].selectedPTODates.length, 0);
    }
});

test('8. Minimum spacing between breaks', async () => {
    const rules = createDefaultRules();
    rules.distribution.minWorkingDaysBetweenBreaks = 10;

    const input: SharedOptimizationInput = {
        startDate: '2027-05-01',
        endDate: '2027-06-30',
        ptoAllowance: 5,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules
    };

    const results = await runAllFive(input);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(results[id], input);
        assert.equal(results[id].validation.isValid, true);
        const spacingRule = results[id].validation.hardConstraints.find(
            c => c.code === 'BREAK_SPACING'
        );
        assert.equal(spacingRule?.satisfied, true);
    }
});

test('9. Maximum consecutive PTO days', async () => {
    const rules = createDefaultRules();
    rules.allocation.maxConsecutivePTOWorkingDays = 1;

    const input: SharedOptimizationInput = {
        startDate: '2027-05-01',
        endDate: '2027-06-30',
        ptoAllowance: 3,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules
    };

    const results = await runAllFive(input);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(results[id], input);
        const consecConstraint = results[id].validation.hardConstraints.find(
            c => c.code === 'MAX_CONSECUTIVE_PTO'
        );
        assert.equal(consecConstraint?.satisfied, true);
    }
});

test('10. Overlapping break categories vs non-overlapping category counts', async () => {
    const baseRules = createDefaultRules();
    baseRules.breakDuration.allowOverlappingCategoryCounts = false;

    const inputNonOverlap: SharedOptimizationInput = {
        startDate: '2027-05-14',
        endDate: '2027-05-24',
        ptoAllowance: 3,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: baseRules
    };

    const resNonOverlap = await runAllFive(inputNonOverlap);
    // 9-day break (May 15-23) is Medium (>= 7 and < 10): should NOT increment short when overlapping is false
    assert.equal(resNonOverlap.ilp.categoryCounts.medium, 1);
    assert.equal(resNonOverlap.ilp.categoryCounts.short, 0);

    const overlapRules = createDefaultRules();
    overlapRules.breakDuration.allowOverlappingCategoryCounts = true;
    const inputOverlap: SharedOptimizationInput = {
        ...inputNonOverlap,
        rules: overlapRules
    };
    const resOverlap = await runAllFive(inputOverlap);
    // With overlapping enabled, a 9-day break satisfies both Short (>=4) and Medium (>=7)
    assert.equal(resOverlap.ilp.categoryCounts.medium, 1);
    assert.equal(resOverlap.ilp.categoryCounts.short, 1);
});

test('11. Date ranges crossing calendar years (2026-12-20 to 2027-01-10)', async () => {
    const crossYearHolidays: PublicHoliday[] = [
        { date: '2026-12-25', name: 'Christmas 2026' },
        ...PUBLIC_HOLIDAYS_2027
    ];
    const input: SharedOptimizationInput = {
        startDate: '2026-12-20',
        endDate: '2027-01-10',
        ptoAllowance: 4,
        publicHolidays: crossYearHolidays,
        rules: createDefaultRules()
    };

    const results = await runAllFive(input);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(results[id], input);
        assert.equal(results[id].validation.isValid, true);
        assert.ok(results[id].totalCalendarDaysOff >= 8);
    }
    for (const id of EXACT_ALGOS) {
        assert.equal(results[id].totalCalendarDaysOff, 10);
    }
});

test('12. Leap years (February 2028 includes 2028-02-29)', async () => {
    const leapDays = buildCalendarDays('2028-02-01', '2028-03-05', []);
    assert.ok(leapDays.some(d => d.date === '2028-02-29'));

    const input: SharedOptimizationInput = {
        startDate: '2028-02-24',
        endDate: '2028-03-05',
        ptoAllowance: 2,
        publicHolidays: [{ date: '2028-02-29', name: 'Leap Day Holiday' }],
        rules: createDefaultRules()
    };

    const results = await runAllFive(input);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(results[id], input);
        assert.ok(!results[id].selectedPTODates.includes('2028-02-29'));
    }
});

test('13. Infeasible configurations (impossible break count requirements)', async () => {
    const rules = createDefaultRules();
    rules.breakDuration.extended.enabled = true;
    rules.breakDuration.extended.minCount = 3; // Impossible to get three 14-day breaks with 2 PTO days

    const input: SharedOptimizationInput = {
        startDate: '2027-05-01',
        endDate: '2027-06-30',
        ptoAllowance: 2,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules
    };

    const results = await runAllFive(input);
    for (const id of ALL_ALGOS) {
        assert.equal(results[id].status, 'infeasible');
        assert.equal(results[id].validation.isValid, false);
        assert.equal(results[id].selectedPTODates.length, 0);
    }
});

test('14. Multiple equally optimal solutions', async () => {
    // Two identical normal weeks with no holidays: 1 PTO day can produce a 3-day weekend on any Mon or Fri
    const input: SharedOptimizationInput = {
        startDate: '2027-06-05',
        endDate: '2027-06-20',
        ptoAllowance: 1,
        publicHolidays: [],
        rules: createDefaultRules()
    };

    const results = await runAllFive(input);
    for (const id of EXACT_ALGOS) {
        assertCommonInvariants(results[id], input);
        assert.equal(results[id].totalCalendarDaysOff, 3);
        assert.equal(results[id].totalPTOConsumed, 1);
    }
});

test('15. Unused PTO policy and minimize_pto_consumption objective', async () => {
    const rules = createDefaultRules();
    rules.allocation.allowUnusedPTO = true;
    rules.distribution.minNumberOfBreaks = 1;
    rules.objectives.primary = 'minimize_pto_consumption';

    const input: SharedOptimizationInput = {
        startDate: '2027-10-23',
        endDate: '2027-11-02',
        ptoAllowance: 5,
        publicHolidays: PUBLIC_HOLIDAYS_2027, // Deepavali is Thu 2027-10-28 -> 1 PTO on Fri 2027-10-29 makes a 4-day break!
        rules
    };

    const results = await runAllFive(input);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(results[id], input);
        assert.equal(results[id].totalPTOConsumed, 1);
        assert.equal(results[id].remainingPTOAllowance, 4);
        assert.deepEqual(results[id].selectedPTODates, ['2027-10-29']);
    }
});

test('16. Date ranges containing no working days (weekend-only range)', async () => {
    const input: SharedOptimizationInput = {
        startDate: '2027-02-06', // Sat CNY Day 1
        endDate: '2027-02-08', // Mon CNY off-in-lieu
        ptoAllowance: 3,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: createDefaultRules()
    };

    const results = await runAllFive(input);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(results[id], input);
        assert.equal(results[id].totalPTOConsumed, 0);
        assert.equal(results[id].selectedPTODates.length, 0);
    }
});

test('17. Genetic Algorithm deterministic reproducibility with fixed random seed', async () => {
    const input: SharedOptimizationInput = {
        startDate: '2027-01-01',
        endDate: '2027-12-31',
        ptoAllowance: 10,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: createDefaultRules()
    };

    const configs1 = createDefaultAlgorithmConfigs();
    configs1.genetic.randomSeed = 12345;
    configs1.genetic.populationSize = 50;
    configs1.genetic.maxGenerations = 60;

    const configs2 = createDefaultAlgorithmConfigs();
    configs2.genetic.randomSeed = 12345;
    configs2.genetic.populationSize = 50;
    configs2.genetic.maxGenerations = 60;

    const run1 = await runAlgorithmById('genetic', input, configs1);
    const run2 = await runAlgorithmById('genetic', input, configs2);

    assert.deepEqual(run1.selectedPTODates, run2.selectedPTODates);
    assert.equal(run1.objectiveScore, run2.objectiveScore);
});

test('18. Full-year Singapore 2027 integration across all 5 algorithms & legacy planner', async () => {
    const legacySuggested = getMaximizePTO(
        '2027-01-01',
        7,
        PUBLIC_HOLIDAYS_2027,
        '2027-12-31'
    );
    assert.equal(legacySuggested.length, 7);

    const input: SharedOptimizationInput = {
        startDate: '2027-01-01',
        endDate: '2027-12-31',
        ptoAllowance: 7,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: createDefaultRules()
    };

    const results = await runAllFive(input);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(results[id], input);
        assert.equal(results[id].validation.isValid, true);
        assert.ok(results[id].totalCalendarDaysOff >= 18);
    }
});

test('19. 15 PTO days with prohibited date range overlapping suggested PTO dates and allowUnusedPTO unchecked by default', async () => {
    const rules = createDefaultRules();
    assert.equal(rules.allocation.allowUnusedPTO, false);
    assert.equal(rules.breakDuration.short.enabled, false);
    assert.equal(rules.breakDuration.medium.enabled, false);
    assert.equal(rules.breakDuration.long.enabled, false);
    assert.equal(rules.breakDuration.extended.enabled, false);
    assert.equal(rules.breakDuration.allowOverlappingCategoryCounts, false);

    // Prohibit May 18-21 and March 8-12 (which overlap with prime holiday bridges)
    rules.restrictions.prohibitedDateRanges = [
        { id: 'p1', startDate: '2027-05-18', endDate: '2027-05-21', label: 'May block' },
        { id: 'p2', startDate: '2027-03-08', endDate: '2027-03-12', label: 'March block' }
    ];

    const input: SharedOptimizationInput = {
        startDate: '2027-01-01',
        endDate: '2027-12-31',
        ptoAllowance: 15,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules
    };

    const results = await runAllFive(input);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(results[id], input);
        assert.equal(results[id].validation.isValid, true);
        assert.equal(
            results[id].totalPTOConsumed,
            15,
            `${id}: expected 15 PTO days consumed, got ${results[id].totalPTOConsumed}`
        );
        assert.equal(results[id].selectedPTODates.length, 15);
        for (const d of results[id].selectedPTODates) {
            assert.ok(
                !(d >= '2027-05-18' && d <= '2027-05-21') &&
                    !(d >= '2027-03-08' && d <= '2027-03-12'),
                `${id}: allocated prohibited date ${d}`
            );
        }
    }

    // Also verify legacy getMaximizePTO with excluded dates
    const calDays = buildCalendarDays('2027-01-01', '2027-12-31', PUBLIC_HOLIDAYS_2027, rules.restrictions);
    const excluded = new Set(calDays.filter(d => d.isBlackout).map(d => d.date));
    const legacy15 = getMaximizePTO('2027-01-01', 15, PUBLIC_HOLIDAYS_2027, '2027-12-31', excluded);
    assert.equal(legacy15.length, 15);
});

test('20. Required PTO Date Ranges and conflict detection with Prohibited Date Ranges', async () => {
    // 20a: Valid required PTO date range spanning May 18-21 (where May 20 is Vesak Day public holiday)
    const rulesValid = createDefaultRules();
    rulesValid.restrictions.requiredDateRanges = [
        { id: 'req1', startDate: '2027-05-18', endDate: '2027-05-21', label: 'May Trip' }
    ];
    const inputValid: SharedOptimizationInput = {
        startDate: '2027-05-01',
        endDate: '2027-05-31',
        ptoAllowance: 3,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: rulesValid
    };

    const resValid = await runAllFive(inputValid);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(resValid[id], inputValid);
        assert.equal(resValid[id].validation.isValid, true);
        assert.deepEqual(resValid[id].selectedPTODates, [
            '2027-05-18',
            '2027-05-19',
            '2027-05-21'
        ]);
    }

    // 20b: Conflicting required date range and prohibited date range -> infeasible
    const rulesConflict = createDefaultRules();
    rulesConflict.restrictions.requiredDateRanges = [
        { id: 'req1', startDate: '2027-05-18', endDate: '2027-05-21' }
    ];
    rulesConflict.restrictions.prohibitedDateRanges = [
        { id: 'pro1', startDate: '2027-05-19', endDate: '2027-05-25' }
    ];
    const inputConflict: SharedOptimizationInput = {
        startDate: '2027-05-01',
        endDate: '2027-05-31',
        ptoAllowance: 5,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: rulesConflict
    };

    const resConflict = await runAllFive(inputConflict);
    for (const id of ALL_ALGOS) {
        assert.equal(resConflict[id].status, 'infeasible');
        assert.equal(resConflict[id].validation.isValid, false);
        assert.equal(resConflict[id].selectedPTODates.length, 0);
    }
});

test('21. ICT Suite (Scenarios 1-5): 0 quota, 40-day quota, two 20-day periods, multiple smaller periods, and multi-month separation', async () => {
    // ICT-1: ICT allowance of zero
    const rulesZero = createDefaultRules();
    rulesZero.ict.enabled = true;
    rulesZero.ict.annualICTQuota = 0;
    const inputZero: SharedOptimizationInput = {
        startDate: '2027-05-01',
        endDate: '2027-05-31',
        ptoAllowance: 3,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: rulesZero
    };
    const resZero = await runAllFive(inputZero);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(resZero[id], inputZero);
        assert.equal(resZero[id].totalICTConsumed, 0);
        assert.equal(resZero[id].totalPTOConsumed, 3);
    }

    // ICT-2: ICT allowance of 40 calendar days
    const rules40 = createDefaultRules();
    rules40.ict.enabled = true;
    rules40.ict.annualICTQuota = 40;
    rules40.ict.allowUnusedICTQuota = false;
    const input40: SharedOptimizationInput = {
        startDate: '2027-01-01',
        endDate: '2027-12-31',
        ptoAllowance: 5,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: rules40
    };
    const res40 = await runAllFive(input40);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(res40[id], input40);
        assert.equal(res40[id].totalICTConsumed, 40);
        assert.equal(res40[id].remainingICTAllowance, 0);
        assert.equal(res40[id].totalPTOConsumed, 5);
    }

    // ICT-3: ICT divided into two separate 20-day periods
    const rules2x20 = createDefaultRules();
    rules2x20.ict.enabled = true;
    rules2x20.ict.annualICTQuota = 40;
    rules2x20.ict.allowUnusedICTQuota = false;
    rules2x20.ict.minNumberOfICTPeriods = 2;
    rules2x20.ict.maxNumberOfICTPeriods = 2;
    rules2x20.ict.minPeriodDuration = 20;
    rules2x20.ict.maxPeriodDuration = 20;
    const input2x20: SharedOptimizationInput = {
        startDate: '2027-01-01',
        endDate: '2027-06-30',
        ptoAllowance: 2,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: rules2x20
    };
    const res2x20 = await runAllFive(input2x20);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(res2x20[id], input2x20);
        assert.equal(res2x20[id].totalICTConsumed, 40);
        assert.equal(res2x20[id].numberOfICTPeriods, 2);
        assert.deepEqual(
            res2x20[id].ictPeriods.map(p => p.duration),
            [20, 20]
        );
    }

    // ICT-4 & ICT-5: ICT divided into multiple smaller periods (14 + 14 + 12 = 40) separated by several months
    const rulesMulti = createDefaultRules();
    rulesMulti.ict.enabled = true;
    rulesMulti.ict.annualICTQuota = 40;
    rulesMulti.ict.allowUnusedICTQuota = false;
    rulesMulti.ict.minNumberOfICTPeriods = 3;
    rulesMulti.ict.maxNumberOfICTPeriods = 3;
    rulesMulti.ict.minPeriodDuration = 12;
    rulesMulti.ict.maxPeriodDuration = 14;
    rulesMulti.ict.minCalendarDaysBetweenICTPeriods = 60;
    const inputMulti: SharedOptimizationInput = {
        startDate: '2027-01-01',
        endDate: '2027-12-31',
        ptoAllowance: 3,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: rulesMulti
    };
    const resMulti = await runAllFive(inputMulti);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(resMulti[id], inputMulti);
        assert.equal(resMulti[id].totalICTConsumed, 40);
        assert.equal(resMulti[id].numberOfICTPeriods, 3);
        for (const p of resMulti[id].ictPeriods) {
            assert.ok(p.duration >= 12 && p.duration <= 14);
        }
        for (let i = 0; i < resMulti[id].ictPeriods.length - 1; i++) {
            const gap =
                resMulti[id].ictPeriods[i + 1].startIndex -
                resMulti[id].ictPeriods[i].endIndex -
                1;
            assert.ok(gap >= 60);
        }
    }
});

test('22. ICT Suite (Scenarios 6-10 & 17-18): Weekend/PH inclusion, PTO+ICT connection, unused ICT quota, separate vs combined breaks', async () => {
    // ICT-6 & ICT-7 & ICT-10: Fixed ICT period 2027-01-04 (Mon) to 2027-01-17 (Sun) = 14 calendar days
    // plus another fixed ICT period 2027-03-08 (Mon) to 2027-03-12 (Fri) containing Hari Raya Puasa (Wed 2027-03-10) = 5 calendar days
    // Total ICT consumed = 19 calendar days out of 40 (21 unused ICT days)
    const rules = createDefaultRules();
    rules.ict.enabled = true;
    rules.ict.annualICTQuota = 40;
    rules.ict.allowUnusedICTQuota = true;
    rules.ict.fixedICTPeriods = [
        { id: 'f1', startDate: '2027-01-04', endDate: '2027-01-17', label: 'Jan ICT' },
        { id: 'f2', startDate: '2027-03-08', endDate: '2027-03-12', label: 'Mar ICT (with PH)' }
    ];

    const input: SharedOptimizationInput = {
        startDate: '2027-01-01',
        endDate: '2027-03-31',
        ptoAllowance: 2,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules
    };

    const results = await runAllFive(input);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(results[id], input);
        assert.equal(results[id].totalICTConsumed, 19);
        assert.equal(results[id].remainingICTAllowance, 21);
        assert.equal(results[id].numberOfICTPeriods, 2);
        assert.equal(results[id].totalPTOConsumed, 2);
        // Jan 1 (New Year's Day Fri) + Jan 2-3 (Sat-Sun) + Jan 4-17 (14d ICT) = 17-day continuous break!
        // Mar 6-7 (Sat-Sun) + Mar 8-12 (5d ICT containing Hari Raya Puasa) + Mar 13-14 (Sat-Sun) = 9-day continuous break!
        assert.ok(results[id].longestContinuousBreak >= 17);
        assert.ok(results[id].breaks.length >= 2);
        // ICT break must not be counted as an extended break
        assert.equal(results[id].categoryCounts.extended, 0, `${id}: ICT break must not be counted as an extended break`);
    }

    // ICT-8 & ICT-9 & ICT-18: ICT connected directly to PTO and public holidays into a single continuous break
    const rulesConnect = createDefaultRules();
    rulesConnect.ict.enabled = true;
    rulesConnect.ict.annualICTQuota = 40;
    rulesConnect.ict.allowUnusedICTQuota = true;
    // Tue 2027-05-18 to Wed 2027-05-19 as ICT (2 days), adjacent to Mon May 17 (Hari Raya Haji) and Thu May 20 (Vesak Day)
    // Taking 1 PTO day on Fri 2027-05-21 connects Sat May 15..Sun May 23 into a single 9-day continuous break!
    rulesConnect.ict.fixedICTPeriods = [
        { id: 'c1', startDate: '2027-05-18', endDate: '2027-05-19', label: 'Mid-week ICT' }
    ];
    const inputConnect: SharedOptimizationInput = {
        startDate: '2027-05-15',
        endDate: '2027-05-23',
        ptoAllowance: 1,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: rulesConnect
    };
    const resConnect = await runAllFive(inputConnect);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(resConnect[id], inputConnect);
        assert.equal(resConnect[id].totalICTConsumed, 2);
        assert.equal(resConnect[id].totalPTOConsumed, 1);
        assert.deepEqual(resConnect[id].selectedPTODates, ['2027-05-21']);
        assert.equal(resConnect[id].longestContinuousBreak, 9);
        assert.equal(resConnect[id].breaks.length, 1);
        const brk = resConnect[id].breaks[0];
        assert.equal(brk.ptoUsed, 1);
        assert.equal(brk.ictUsed, 2);
        assert.equal(brk.publicHolidayDays, 2);
        assert.equal(brk.weekendDays, 4);
    }
});

test('23. ICT Suite (Scenarios 11-16 & 19-20): Quota overflow, overlapping fixed ICT, PTO/ICT conflict, out-of-range, duration/spacing bounds, and 0 remaining working days', async () => {
    // ICT-11: ICT allocation exceeding available quota -> infeasible
    const rules11 = createDefaultRules();
    rules11.ict.enabled = true;
    rules11.ict.annualICTQuota = 10;
    rules11.ict.minICTDaysToAllocate = 15;
    const res11 = await runAllFive({
        startDate: '2027-05-01',
        endDate: '2027-05-31',
        ptoAllowance: 2,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: rules11
    });
    for (const id of ALL_ALGOS) {
        assert.equal(res11[id].status, 'infeasible');
        assert.equal(res11[id].validation.isValid, false);
    }

    // ICT-12: Fixed ICT periods that overlap -> infeasible
    const rules12 = createDefaultRules();
    rules12.ict.enabled = true;
    rules12.ict.fixedICTPeriods = [
        { id: 'o1', startDate: '2027-05-03', endDate: '2027-05-10' },
        { id: 'o2', startDate: '2027-05-08', endDate: '2027-05-14' }
    ];
    const res12 = await runAllFive({
        startDate: '2027-05-01',
        endDate: '2027-05-31',
        ptoAllowance: 2,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: rules12
    });
    for (const id of ALL_ALGOS) {
        assert.equal(res12[id].status, 'infeasible');
    }

    // ICT-13 & ICT-20: Fixed ICT period overlapping with Required PTO / Prohibited range -> infeasible
    const rules13 = createDefaultRules();
    rules13.ict.enabled = true;
    rules13.ict.fixedICTPeriods = [
        { id: 'f1', startDate: '2027-05-10', endDate: '2027-05-14' }
    ];
    rules13.restrictions.requiredDateRanges = [
        { id: 'r1', startDate: '2027-05-12', endDate: '2027-05-13' }
    ];
    const res13 = await runAllFive({
        startDate: '2027-05-01',
        endDate: '2027-05-31',
        ptoAllowance: 2,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: rules13
    });
    for (const id of ALL_ALGOS) {
        assert.equal(res13[id].status, 'infeasible');
    }

    // ICT-14: Fixed ICT period outside the selected date range -> infeasible
    const rules14 = createDefaultRules();
    rules14.ict.enabled = true;
    rules14.ict.fixedICTPeriods = [
        { id: 'f1', startDate: '2027-04-10', endDate: '2027-04-20' }
    ];
    const res14 = await runAllFive({
        startDate: '2027-05-01',
        endDate: '2027-05-31',
        ptoAllowance: 2,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: rules14
    });
    for (const id of ALL_ALGOS) {
        assert.equal(res14[id].status, 'infeasible');
    }

    // ICT-15: Minimum and maximum ICT period duration violation -> infeasible
    const rules15 = createDefaultRules();
    rules15.ict.enabled = true;
    rules15.ict.minPeriodDuration = 10;
    rules15.ict.maxPeriodDuration = 14;
    rules15.ict.fixedICTPeriods = [
        { id: 'f1', startDate: '2027-05-03', endDate: '2027-05-07' } // 5 days < min 10
    ];
    const res15 = await runAllFive({
        startDate: '2027-05-01',
        endDate: '2027-05-31',
        ptoAllowance: 2,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: rules15
    });
    for (const id of ALL_ALGOS) {
        assert.equal(res15[id].status, 'infeasible');
    }

    // ICT-16: Minimum spacing between ICT periods violation -> infeasible
    const rules16 = createDefaultRules();
    rules16.ict.enabled = true;
    rules16.ict.minCalendarDaysBetweenICTPeriods = 20;
    rules16.ict.fixedICTPeriods = [
        { id: 'f1', startDate: '2027-05-03', endDate: '2027-05-07' },
        { id: 'f2', startDate: '2027-05-12', endDate: '2027-05-16' } // only 4 days gap < 20
    ];
    const res16 = await runAllFive({
        startDate: '2027-05-01',
        endDate: '2027-05-31',
        ptoAllowance: 2,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: rules16
    });
    for (const id of ALL_ALGOS) {
        assert.equal(res16[id].status, 'infeasible');
    }

    // ICT-19: No available working days for additional PTO (ICT covers entire range)
    const rules19 = createDefaultRules();
    rules19.allocation.allowUnusedPTO = true;
    rules19.ict.enabled = true;
    rules19.ict.fixedICTPeriods = [
        { id: 'f1', startDate: '2027-06-01', endDate: '2027-06-10' }
    ];
    const input19: SharedOptimizationInput = {
        startDate: '2027-06-01',
        endDate: '2027-06-10',
        ptoAllowance: 4,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: rules19
    };
    const res19 = await runAllFive(input19);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(res19[id], input19);
        assert.equal(res19[id].totalICTConsumed, 10);
        assert.equal(res19[id].totalPTOConsumed, 0);
        assert.equal(res19[id].totalCalendarDaysOff, 10);
    }
});

test('24. Saturday Public Holidays Off-in-Lieu: Next working day replacement (Monday or Tuesday) vs Credited Off-in-Lieu (used strictly after holiday date & prioritised before PTO)', async () => {
    // 1. Verify Saturday public holiday detection and following working day resolution in 2027 (excludes 2028-01-01 from checkboxes):
    // - 2027-02-06 (Sat) Chinese New Year (Day 1) -> Sun Feb 7 is CNY Day 2, Mon Feb 8 is CNY Holiday off-in-lieu -> Next working day is Tuesday 2027-02-09
    // - 2027-05-01 (Sat) Labour Day -> Next working day is Monday 2027-05-03
    // - 2027-12-25 (Sat) Christmas -> Next working day is Monday 2027-12-27
    const resolution = resolveSaturdayHolidays(PUBLIC_HOLIDAYS_2027);
    assert.deepEqual(
        resolution.saturdayHolidayItems.map(h => ({
            date: h.date,
            nextWorkingDay: h.nextWorkingDay
        })),
        [
            { date: '2027-02-06', nextWorkingDay: '2027-02-09' },
            { date: '2027-05-01', nextWorkingDay: '2027-05-03' },
            { date: '2027-12-25', nextWorkingDay: '2027-12-27' }
        ]
    );

    // 2. Mode A ('next_working_day'): CNY Day 1 (2027-02-06) placed on following working day (Tuesday 2027-02-09)
    // Creates a 4-day continuous break (Sat Feb 6 - Tue Feb 9) with 0 PTO consumed and 2027-02-09 in selectedOffInLieuDates
    const rulesNextWorkDay = createDefaultRules();
    rulesNextWorkDay.saturdayHolidays = {
        '2027-02-06': 'next_working_day'
    };
    const inputNextWorkDay: SharedOptimizationInput = {
        startDate: '2027-02-01',
        endDate: '2027-02-14',
        ptoAllowance: 0,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: rulesNextWorkDay
    };
    const resNextWorkDay = await runAllFive(inputNextWorkDay);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(resNextWorkDay[id], inputNextWorkDay);
        assert.equal(resNextWorkDay[id].totalPTOConsumed, 0);
        assert.deepEqual(resNextWorkDay[id].fixedOffInLieuDates, ['2027-02-09']);
        assert.deepEqual(resNextWorkDay[id].selectedOffInLieuDates, ['2027-02-09']);
        assert.equal(resNextWorkDay[id].longestContinuousBreak, 4);
    }

    // 3. Mode B ('credit_oil'): Labour Day (2027-05-01 Saturday) credited as Off-in-Lieu to the PTO pool.
    // Must only be used strictly AFTER 2027-05-01, even when April has working days before 2027-05-01.
    const rulesCreditOil = createDefaultRules();
    rulesCreditOil.saturdayHolidays = {
        '2027-05-01': 'credit_oil'
    };
    const inputCreditOil: SharedOptimizationInput = {
        startDate: '2027-04-26',
        endDate: '2027-05-09',
        ptoAllowance: 1, // 1 regular PTO + 1 credited OIL (earmarked > 2027-05-01) = 2 total leave days
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: rulesCreditOil
    };
    const resCreditOil = await runAllFive(inputCreditOil);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(resCreditOil[id], inputCreditOil);
        assert.equal(resCreditOil[id].totalPTOConsumed, 1, `${id}: expected 1 regular PTO consumed`);
        assert.equal(
            resCreditOil[id].creditedOffInLieuDates.length,
            1,
            `${id}: expected 1 credited Off-in-Lieu consumed`
        );
        const oilDate = resCreditOil[id].creditedOffInLieuDates[0];
        assert.ok(
            oilDate > '2027-05-01',
            `${id}: credited Off-in-Lieu (${oilDate}) must be strictly after 2027-05-01`
        );
        assert.ok(!resCreditOil[id].selectedPTODates.includes(oilDate));
    }

    // 4. Prioritise using credited Off-in-Lieu first before regular PTOs when unused PTO is allowed
    const rulesPrioritiseOil = createDefaultRules();
    rulesPrioritiseOil.allocation.allowUnusedPTO = true;
    rulesPrioritiseOil.allocation.minPTOToAllocate = 1;
    rulesPrioritiseOil.objectives.primary = 'minimize_pto_consumption';
    rulesPrioritiseOil.saturdayHolidays = {
        '2027-05-01': 'credit_oil'
    };
    const inputPrioritiseOil: SharedOptimizationInput = {
        startDate: '2027-04-26',
        endDate: '2027-05-09',
        ptoAllowance: 3,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: rulesPrioritiseOil
    };
    const resPrioritiseOil = await runAllFive(inputPrioritiseOil);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(resPrioritiseOil[id], inputPrioritiseOil);
        assert.equal(
            resPrioritiseOil[id].creditedOffInLieuDates.length,
            1,
            `${id}: should use credited Off-in-Lieu first`
        );
        assert.ok(resPrioritiseOil[id].creditedOffInLieuDates[0] > '2027-05-01');
        assert.equal(
            resPrioritiseOil[id].totalPTOConsumed,
            0,
            `${id}: should consume 0 regular PTO when 1 credited Off-in-Lieu satisfies minimum allocation`
        );
    }

    // 5. Verify 1 Jan 2028 (New Year's Day) and 2 Jan 2028 (Sunday) are included in leave allocation & break calculations
    const rulesNewYear2028 = createDefaultRules();
    rulesNewYear2028.saturdayHolidays = {
        '2027-12-25': 'next_working_day' // Mon 2027-12-27
    };
    const inputNewYear2028: SharedOptimizationInput = {
        startDate: '2027-12-25',
        endDate: '2028-01-02',
        ptoAllowance: 4, // Tue Dec 28 - Fri Dec 31 bridges Christmas weekend + Mon Dec 27 OIL to Sat Jan 1 2028 New Year + Sun Jan 2 = 9-day break!
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: rulesNewYear2028
    };
    const resNewYear2028 = await runAllFive(inputNewYear2028);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(resNewYear2028[id], inputNewYear2028);
        assert.equal(resNewYear2028[id].totalPTOConsumed, 4);
        assert.deepEqual(resNewYear2028[id].fixedOffInLieuDates, ['2027-12-27']);
        assert.equal(
            resNewYear2028[id].longestContinuousBreak,
            9,
            `${id}: expected a 9-day continuous break bridging Dec 25 2027 through Jan 2 2028, got ${resNewYear2028[id].longestContinuousBreak}`
        );
    }

    // 6. Verify Christmas Off-in-Lieu ('credit_oil' on 2027-12-25) can only be used within 2027
    // and is prioritised on 2027-12-27 instead of 2027-12-31 (implied unofficial half-day on 31 Dec)
    const rulesXmasOil = createDefaultRules();
    rulesXmasOil.saturdayHolidays = {
        '2027-12-25': 'credit_oil'
    };
    const inputXmasOil: SharedOptimizationInput = {
        startDate: '2027-12-25',
        endDate: '2028-01-02',
        ptoAllowance: 0, // 0 regular PTO + 1 credited Christmas OIL
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: rulesXmasOil
    };
    const resXmasOil = await runAllFive(inputXmasOil);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(resXmasOil[id], inputXmasOil);
        assert.equal(resXmasOil[id].totalPTOConsumed, 0);
        assert.deepEqual(
            resXmasOil[id].creditedOffInLieuDates,
            ['2027-12-27'],
            `${id}: expected Christmas Off-in-Lieu to be placed on 2027-12-27 instead of 2027-12-31`
        );
        assert.deepEqual(resXmasOil[id].selectedOffInLieuDates, ['2027-12-27']);
    }

    // 7. Verify Suggested Break Permutations for 20 PTO days (e.g. 1 Extended break (14d) + 1 Short break (4d))
    const rulesPerm = createDefaultRules();
    const calDays2027 = buildCalendarDays('2027-01-01', '2028-01-02', PUBLIC_HOLIDAYS_2027, rulesPerm.restrictions);
    const perms20 = generateSuggestedBreakPermutations(calDays2027, 20, rulesPerm);
    assert.ok(perms20.length >= 4, 'Expected at least 4 suggested break permutations for 20 PTO days');
    const extAndShort = perms20.find(
        p => p.counts.extended === 1 && p.counts.short === 1 && p.counts.medium === 0 && p.counts.long === 0
    );
    assert.ok(extAndShort, 'Expected 1 Extended break (14d) + 1 Short break (4d) permutation for 20 PTO days');

    rulesPerm.breakDuration.extended.enabled = true;
    rulesPerm.breakDuration.extended.minCount = 1;
    rulesPerm.breakDuration.short.enabled = true;
    rulesPerm.breakDuration.short.minCount = 1;
    const inputPerm: SharedOptimizationInput = {
        startDate: '2027-01-01',
        endDate: '2028-01-02',
        ptoAllowance: 20,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: rulesPerm
    };
    const resPerm = await runAllFive(inputPerm);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(resPerm[id], inputPerm);
        assert.equal(resPerm[id].totalPTOConsumed, 20, `${id}: expected 20 PTO days consumed`);
        assert.ok(resPerm[id].categoryCounts.extended >= 1, `${id}: expected at least 1 Extended break (>=14d)`);
        assert.ok(resPerm[id].categoryCounts.short >= 1, `${id}: expected at least 1 Short break (>=4d)`);
    }

    // 8. Verify minContinuousBreakDuration filters out 3-day blocks (weekends + 1 PH) and recalculates for higher thresholds (e.g. 6+ days)
    const rulesMinCont = createDefaultRules();
    rulesMinCont.breakDuration.minContinuousBreakDuration = 6;
    const inputMinCont: SharedOptimizationInput = {
        startDate: '2027-03-01',
        endDate: '2027-03-31',
        ptoAllowance: 4,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: rulesMinCont
    };
    const resMinCont = await runAllFive(inputMinCont);
    for (const id of ALL_ALGOS) {
        assertCommonInvariants(resMinCont[id], inputMinCont);
        assert.equal(resMinCont[id].totalPTOConsumed, 4);
        // Every listed continuous break must be >= 6 calendar days (3-day Good Friday weekend is excluded when not extended to >= 6 days)
        for (const b of resMinCont[id].breaks) {
            assert.ok(
                b.duration >= 6,
                `${id}: break [${b.startDate}..${b.endDate}] duration ${b.duration} < minContinuousBreakDuration (6)`
            );
        }
    }
});

test('25. Custom Public Holiday CSV Parser (["Holiday","Date"] in DD-MM-YYYY), Saturday OIL year inference, and uncapped PTO (>30 days)', async () => {
    // 1. Valid quoted CSV with UTF-8 BOM, CRLF, header, escaped quotes, and commas inside holiday names
    const bomCrlfCsv = [
        '\uFEFF"Holiday","Date"',
        '"New Year\'s Day","01-01-2028"',
        '"Spring Festival, Day 1","26-01-2028"',
        '"Founder\'s ""Special"" Day","05-08-2028"', // Saturday in 2028
        '"Duplicate Date","01-01-2028"',
        '"Christmas Day","25-12-2028"',
        ''
    ].join('\r\n');

    const parsed = parseHolidayCSV(bomCrlfCsv);
    assert.deepEqual(parsed.errors, []);
    assert.equal(parsed.warnings.length, 1);
    assert.equal(parsed.detectedYear, 2028);
    assert.deepEqual(parsed.holidays, [
        { date: '2028-01-01', name: "New Year's Day" },
        { date: '2028-01-26', name: 'Spring Festival, Day 1' },
        { date: '2028-08-05', name: 'Founder\'s "Special" Day' },
        { date: '2028-12-25', name: 'Christmas Day' }
    ]);

    // 2. Saturday holiday resolution works dynamically for inferred 2028 year (2028-01-01 & 2028-08-05 are Saturdays)
    const sat2028 = resolveSaturdayHolidays(parsed.holidays);
    assert.deepEqual(
        sat2028.saturdayHolidayItems.map(h => ({ date: h.date, nextWorkingDay: h.nextWorkingDay })),
        [
            { date: '2028-01-01', nextWorkingDay: '2028-01-03' },
            { date: '2028-08-05', nextWorkingDay: '2028-08-07' }
        ]
    );

    // 3. Round-trip generateSampleHolidayCSV -> parseHolidayCSV preserves all SG 2027 holidays
    const sampleCsv = generateSampleHolidayCSV(PUBLIC_HOLIDAYS_2027);
    const roundTripped = parseHolidayCSV(sampleCsv);
    assert.deepEqual(roundTripped.errors, []);
    assert.equal(roundTripped.detectedYear, 2027);
    assert.deepEqual(roundTripped.holidays, PUBLIC_HOLIDAYS_2027);

    // 4. Rejects invalid DD-MM-YYYY dates (non-leap Feb 29, day 32, YYYY-MM-DD format) and reversed columns
    const badDates = parseHolidayCSV(
        '"Holiday","Date"\n"Bad Leap","29-02-2027"\n"Bad Day","32-01-2027"\n"Wrong Format","2027-05-01"\n'
    );
    assert.equal(badDates.errors.length, 3);

    const reversed = parseHolidayCSV('"Date","Holiday"\n"01-01-2027","New Year"');
    assert.equal(reversed.errors.length, 1);

    // 5. Genetic Algorithm handles uncapped PTO allowance > 30 days (e.g. 35 days) cleanly
    const rules35 = createDefaultRules();
    const configs = createDefaultAlgorithmConfigs();
    configs.genetic.populationSize = 40;
    configs.genetic.maxGenerations = 60;
    const input35: SharedOptimizationInput = {
        startDate: '2027-01-01',
        endDate: '2028-01-02',
        ptoAllowance: 35,
        publicHolidays: PUBLIC_HOLIDAYS_2027,
        rules: rules35
    };
    const gaRes35 = await runAlgorithmById('genetic', input35, configs);
    assertCommonInvariants(gaRes35, input35);
    assert.equal(gaRes35.totalPTOConsumed, 35);
});
