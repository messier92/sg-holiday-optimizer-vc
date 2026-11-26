import {
    compareEvaluations,
    computeIntervalObjectiveWeight,
    evaluateObjective,
    type ObjectiveEvaluation
} from '../shared/objectives/index.ts';
import type { CalendarDay, SharedOptimizationInput } from '../shared/types/index.ts';
import type { CPSATModel } from './types.ts';

export function assignCPSATObjectiveWeights(
    model: CPSATModel,
    input: SharedOptimizationInput,
    enableLexicographic: boolean
): void {
    const totalDays = model.calendarDays.length;
    for (const v of model.intervalVars) {
        let weight = computeIntervalObjectiveWeight(
            v.interval,
            input.rules,
            totalDays,
            enableLexicographic
        );
        if (model.availablePTO > model.availableRegularPTO) {
            let postOilDays = 0;
            for (const d of v.interval.ptoDates) {
                if (model.countEarnedOILBeforeDate(d) > 0) postOilDays++;
            }
            weight += postOilDays * 0.25;
        }
        v.objectiveWeight = weight;
    }
}

export function evaluateCPSATSolution(
    calendarDays: CalendarDay[],
    ptoDates: string[],
    input: SharedOptimizationInput,
    enableLexicographic: boolean,
    selectedICTDates: string[] = []
): ObjectiveEvaluation {
    return evaluateObjective(calendarDays, ptoDates, input, enableLexicographic, selectedICTDates);
}

export { compareEvaluations };
