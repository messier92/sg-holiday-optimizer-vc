import {
    buildCalendarDays,
    computeUsableCreditedOIL,
    isWorkingDayAllowedForPTO
} from '../shared/calendar/index.ts';
import type { SharedOptimizationInput } from '../shared/types/index.ts';
import type { Chromosome, GARunContext, SeededRNG } from './types.ts';

/**
 * Deterministic Mulberry32 PRNG for reproducible Genetic Algorithm execution.
 */
export function createSeededRNG(seed: number): SeededRNG {
    let state = (seed >>> 0) || 1;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export function createGARunContext(
    input: SharedOptimizationInput,
    selectedICTDates: string[] = []
): GARunContext {
    const calendarDays = buildCalendarDays(
        input.startDate,
        input.endDate,
        input.publicHolidays,
        input.rules.restrictions,
        input.rules.ict,
        input.rules.saturdayHolidays
    );
    const selectedICTSet = new Set<string>(selectedICTDates);
    const workingDays = calendarDays.filter(
        d => d.isEligibleWorkingDay && !selectedICTSet.has(d.date)
    );
    const M = workingDays.length;

    const availableRegularPTO = Math.max(
        0,
        input.ptoAllowance - input.rules.allocation.reservePTODays
    );
    const { usableCreditedOILCount, countEarnedOILBeforeDate } = computeUsableCreditedOIL(
        calendarDays,
        input.rules,
        input.publicHolidays,
        selectedICTDates
    );
    const availablePTO = availableRegularPTO + usableCreditedOILCount;
    const minPTORequired = input.rules.allocation.allowUnusedPTO
        ? input.rules.allocation.minPTOToAllocate
        : availablePTO;

    const allowedMask = new Uint8Array(M);
    const requiredMask = new Uint8Array(M);
    const dec27BridgeIndices: number[] = [];
    const postOilBridgeIndices: number[] = [];
    const regularBridgeIndices: number[] = [];
    const dec31BridgeIndices: number[] = [];

    for (let i = 0; i < M; i++) {
        const w = workingDays[i];
        if (isWorkingDayAllowedForPTO(w, input.rules, selectedICTSet)) {
            allowedMask[i] = 1;
            const prevCalIsICT =
                w.index > 0 && selectedICTSet.has(calendarDays[w.index - 1].date);
            const nextCalIsICT =
                w.index + 1 < calendarDays.length &&
                selectedICTSet.has(calendarDays[w.index + 1].date);
            if (
                w.isAdjacentToHoliday ||
                w.isAdjacentToWeekend ||
                prevCalIsICT ||
                nextCalIsICT
            ) {
                if (w.date === '2027-12-27') {
                    dec27BridgeIndices.push(i);
                } else if (w.date === '2027-12-31') {
                    dec31BridgeIndices.push(i);
                } else if (usableCreditedOILCount > 0 && countEarnedOILBeforeDate(w.date) > 0) {
                    postOilBridgeIndices.push(i);
                } else {
                    regularBridgeIndices.push(i);
                }
            }
        }
        if (w.isRequiredPTO) {
            requiredMask[i] = 1;
        }
    }

    const bridgePriorityIndices = [
        ...dec27BridgeIndices,
        ...postOilBridgeIndices,
        ...regularBridgeIndices,
        ...dec31BridgeIndices
    ];

    return {
        calendarDays,
        workingDays,
        selectedICTDates,
        selectedICTSet,
        allowedMask,
        requiredMask,
        bridgePriorityIndices,
        availablePTO,
        availableRegularPTO,
        countEarnedOILBeforeDate,
        minPTORequired,
        input
    };
}

export function cloneChromosome(ch: Chromosome): Chromosome {
    return {
        genes: new Uint8Array(ch.genes),
        fitness: ch.fitness,
        primaryScore: ch.primaryScore,
        secondaryScore: ch.secondaryScore,
        isValid: ch.isValid
    };
}

export function chromosomeToDates(genes: Uint8Array, ctx: GARunContext): string[] {
    const dates: string[] = [];
    for (let i = 0; i < genes.length; i++) {
        if (genes[i] === 1) {
            dates.push(ctx.workingDays[i].date);
        }
    }
    return dates;
}
