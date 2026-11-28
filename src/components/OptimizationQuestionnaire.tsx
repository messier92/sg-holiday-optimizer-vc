import { useState } from 'react';
import {
    CheckCircle2,
    ClipboardList,
    Loader2,
    RotateCcw,
    Sparkles
} from 'lucide-react';
import { useOptimization } from '@/context/OptimizationContext';
import {
    ALGORITHM_METADATA,
    type AlgorithmId,
    type PrimaryObjective,
    type SharedOptimizationRules
} from '@/core';

export type Q1BreakType =
    | 'longer_less_frequent'
    | 'shorter_more_frequent'
    | 'balanced_combination'
    | 'no_preference_max_time';

export type Q2Distribution =
    | 'evenly_distributed'
    | 'closer_together'
    | 'no_preference_best_overall';

export type Q3WorkingPeriods =
    | 'maximize_working_days'
    | 'minimize_working_days'
    | 'balanced_working_periods'
    | 'no_preference';

export type Q4PrimaryGoal =
    | 'max_total_days_off'
    | 'max_individual_breaks'
    | 'max_longest_break'
    | 'max_long_breaks_7plus'
    | 'max_pto_efficiency';

export type Q5Profile = 'balanced' | 'aggressive' | 'conservative';

export interface QuestionnaireAnswers {
    q1BreakType: Q1BreakType;
    q2Distribution: Q2Distribution;
    q3WorkingPeriods: Q3WorkingPeriods;
    q4PrimaryGoal: Q4PrimaryGoal;
    q5Profile: Q5Profile;
}

export interface QuestionnaireEvaluation {
    bestFitAlgorithm: AlgorithmId;
    rationale: string;
    mappedPrimaryObjective: PrimaryObjective;
    profileSummary: string;
}

const Q1_OPTIONS: Array<{ value: Q1BreakType; label: string }> = [
    {
        value: 'longer_less_frequent',
        label: 'Longer but less frequent breaks (e.g. 10–14 days).'
    },
    {
        value: 'shorter_more_frequent',
        label: 'Shorter but more frequent breaks (e.g. 4–7 days).'
    },
    {
        value: 'balanced_combination',
        label: 'A balanced combination of both.'
    },
    {
        value: 'no_preference_max_time',
        label: 'No preference — maximize total time off.'
    }
];

const Q2_OPTIONS: Array<{ value: Q2Distribution; label: string }> = [
    {
        value: 'evenly_distributed',
        label: 'Evenly distributed throughout the year.'
    },
    {
        value: 'closer_together',
        label: 'Prefer breaks closer together, followed by longer working periods.'
    },
    {
        value: 'no_preference_best_overall',
        label: 'No preference — prioritize the best overall allocation.'
    }
];

const Q3_OPTIONS: Array<{ value: Q3WorkingPeriods; label: string }> = [
    {
        value: 'maximize_working_days',
        label: 'Maximize consecutive working days between breaks.'
    },
    {
        value: 'minimize_working_days',
        label: 'Minimize consecutive working days — I prefer taking breaks more frequently.'
    },
    {
        value: 'balanced_working_periods',
        label: 'Maintain a balance between working periods and breaks.'
    },
    {
        value: 'no_preference',
        label: 'No preference.'
    }
];

const Q4_OPTIONS: Array<{ value: Q4PrimaryGoal; label: string }> = [
    {
        value: 'max_total_days_off',
        label: 'Maximize total calendar days off.'
    },
    {
        value: 'max_individual_breaks',
        label: 'Maximize the number of individual breaks.'
    },
    {
        value: 'max_longest_break',
        label: 'Maximize the length of my longest continuous break.'
    },
    {
        value: 'max_long_breaks_7plus',
        label: 'Maximize the number of long breaks (7+ days).'
    },
    {
        value: 'max_pto_efficiency',
        label: 'Maximize PTO efficiency — get the most days off from each PTO day used.'
    }
];

const Q5_OPTIONS: Array<{ value: Q5Profile; title: string; label: string }> = [
    {
        value: 'balanced',
        title: 'Balanced',
        label: 'A good mix of longer and shorter breaks, reasonably distributed throughout the year, while maximizing overall time off.'
    },
    {
        value: 'aggressive',
        title: 'Aggressive',
        label: 'Maximize total time off and create the longest possible breaks, even if this means concentrating PTO around certain periods.'
    },
    {
        value: 'conservative',
        title: 'Conservative',
        label: 'Spread PTO more cautiously throughout the year, preserve flexibility, and avoid excessively long working or leave periods.'
    }
];

/**
 * Evaluates the user's 5 questionnaire answers to determine:
 * 1. The best-fit optimization algorithm among the 5 engines (ILP, CP-SAT, DP, Greedy, Genetic).
 * 2. The updated SharedOptimizationRules reflecting their primary/secondary objectives and spacing profile.
 */
export function evaluateQuestionnaire(
    answers: QuestionnaireAnswers,
    prevRules: SharedOptimizationRules
): {
    evaluation: QuestionnaireEvaluation;
    nextRules: SharedOptimizationRules;
} {
    // Score each of the 5 algorithms based on the questionnaire answers
    const scores: Record<AlgorithmId, number> = {
        ilp: 0,
        cpsat: 0,
        dp: 0,
        greedy: 0,
        genetic: 0
    };

    // Q1: Break type preference
    switch (answers.q1BreakType) {
        case 'longer_less_frequent':
            scores.ilp += 3;
            scores.dp += 3;
            scores.cpsat += 2;
            break;
        case 'shorter_more_frequent':
            scores.greedy += 4;
            scores.cpsat += 2;
            break;
        case 'balanced_combination':
            scores.genetic += 3;
            scores.cpsat += 2;
            scores.ilp += 2;
            break;
        case 'no_preference_max_time':
            scores.ilp += 4;
            scores.dp += 2;
            break;
    }

    // Q2: Break distribution throughout the year
    switch (answers.q2Distribution) {
        case 'evenly_distributed':
            scores.genetic += 3;
            scores.cpsat += 3;
            break;
        case 'closer_together':
            scores.dp += 4;
            scores.ilp += 2;
            break;
        case 'no_preference_best_overall':
            scores.ilp += 3;
            scores.dp += 2;
            break;
    }

    // Q3: Working periods between breaks
    switch (answers.q3WorkingPeriods) {
        case 'maximize_working_days':
            scores.cpsat += 4;
            scores.ilp += 2;
            break;
        case 'minimize_working_days':
            scores.greedy += 3;
            scores.genetic += 3;
            break;
        case 'balanced_working_periods':
            scores.dp += 3;
            scores.genetic += 2;
            scores.cpsat += 2;
            break;
        case 'no_preference':
            scores.ilp += 2;
            break;
    }

    // Q4: Primary objective when spending PTO
    let mappedPrimary: PrimaryObjective = 'maximize_total_days_off';
    switch (answers.q4PrimaryGoal) {
        case 'max_total_days_off':
            mappedPrimary = 'maximize_total_days_off';
            scores.ilp += 4;
            scores.dp += 2;
            break;
        case 'max_individual_breaks':
            mappedPrimary = 'maximize_qualifying_breaks';
            scores.cpsat += 3;
            scores.greedy += 3;
            break;
        case 'max_longest_break':
            mappedPrimary = 'maximize_total_days_off';
            scores.dp += 4;
            scores.ilp += 3;
            break;
        case 'max_long_breaks_7plus':
            mappedPrimary = 'maximize_extended_breaks';
            scores.cpsat += 4;
            scores.ilp += 2;
            break;
        case 'max_pto_efficiency':
            mappedPrimary = 'maximize_pto_efficiency';
            scores.greedy += 5;
            scores.ilp += 2;
            break;
    }

    // Q5: Optimization profile
    switch (answers.q5Profile) {
        case 'aggressive':
            scores.ilp += 4;
            scores.dp += 3;
            break;
        case 'balanced':
            scores.genetic += 4;
            scores.cpsat += 3;
            scores.ilp += 2;
            break;
        case 'conservative':
            scores.greedy += 4;
            scores.cpsat += 3;
            break;
    }

    // Pick highest scoring algorithm
    const orderedAlgos: AlgorithmId[] = ['ilp', 'cpsat', 'dp', 'greedy', 'genetic'];
    let bestFitAlgorithm: AlgorithmId = 'ilp';
    let bestScore = -1;
    for (const id of orderedAlgos) {
        if (scores[id] > bestScore) {
            bestScore = scores[id];
            bestFitAlgorithm = id;
        }
    }

    // Configure secondary objectives & spacing rules from answers
    const preferLonger =
        answers.q1BreakType === 'longer_less_frequent' ||
        answers.q4PrimaryGoal === 'max_longest_break' ||
        answers.q4PrimaryGoal === 'max_long_breaks_7plus' ||
        answers.q5Profile === 'aggressive';

    const preferFrequent =
        answers.q1BreakType === 'shorter_more_frequent' ||
        answers.q3WorkingPeriods === 'minimize_working_days' ||
        answers.q4PrimaryGoal === 'max_individual_breaks' ||
        answers.q5Profile === 'conservative';

    const preferEvenDist =
        answers.q2Distribution === 'evenly_distributed' ||
        answers.q3WorkingPeriods === 'balanced_working_periods' ||
        answers.q5Profile === 'balanced' ||
        answers.q5Profile === 'conservative';

    const minConsecPTO = answers.q5Profile === 'conservative' || answers.q1BreakType === 'shorter_more_frequent';

    let minWorkingDaysBetweenBreaks = prevRules.distribution.minWorkingDaysBetweenBreaks;
    if (answers.q3WorkingPeriods === 'maximize_working_days') {
        minWorkingDaysBetweenBreaks = 20;
    } else if (
        answers.q2Distribution === 'closer_together' ||
        answers.q3WorkingPeriods === 'minimize_working_days'
    ) {
        minWorkingDaysBetweenBreaks = 10;
    } else {
        minWorkingDaysBetweenBreaks = 14;
    }

    const nextRules: SharedOptimizationRules = {
        ...prevRules,
        distribution: {
            ...prevRules.distribution,
            minWorkingDaysBetweenBreaks,
            evenlyDistributeBreaks: preferEvenDist
        },
        objectives: {
            primary: mappedPrimary,
            secondaries: {
                ...prevRules.objectives.secondaries,
                prefer_longer_breaks: {
                    enabled: preferLonger || answers.q1BreakType === 'balanced_combination',
                    weight: answers.q5Profile === 'aggressive' ? 2.5 : 1.5
                },
                prefer_more_frequent_breaks: {
                    enabled: preferFrequent || answers.q1BreakType === 'balanced_combination',
                    weight: preferFrequent ? 2.0 : 1.0
                },
                prefer_evenly_distributed_breaks: {
                    enabled: preferEvenDist,
                    weight: answers.q2Distribution === 'evenly_distributed' ? 2.0 : 1.2
                },
                minimize_consecutive_pto: {
                    enabled: minConsecPTO,
                    weight: 1.5
                },
                maximize_total_days_off: {
                    enabled: true,
                    weight: answers.q5Profile === 'aggressive' ? 2.5 : 1.5
                }
            }
        }
    };

    const rationaleMap: Record<AlgorithmId, string> = {
        ilp: 'Integer Linear Programming (ILP) is selected because your answers prioritize globally optimal total time off and high-impact multi-day holiday bridges with mathematical optimality guarantees.',
        cpsat: 'Constraint Programming (CP-SAT) is selected because your answers combine specific break duration targets and structured working-period spacing constraints where Boolean & interval propagation excels.',
        dp: 'Dynamic Programming (DP) is selected because your preferences favor sequential chronological transitions across consecutive break streaks and working-period cooldowns.',
        greedy: 'Greedy Constructive Heuristic is selected because your profile prioritizes maximum marginal PTO efficiency and frequent high-leverage holiday/weekend extensions.',
        genetic: 'Genetic Algorithm (GA) is selected because your Balanced profile blends multiple competing goals — mixing longer and shorter breaks while distributing rest evenly across the year.'
    };

    const profileSummary = `${answers.q5Profile.charAt(0).toUpperCase() + answers.q5Profile.slice(1)} profile • Primary goal: ${
        Q4_OPTIONS.find(o => o.value === answers.q4PrimaryGoal)?.label.replace(/\.$/, '') ?? ''
    }`;

    return {
        evaluation: {
            bestFitAlgorithm,
            rationale: rationaleMap[bestFitAlgorithm],
            mappedPrimaryObjective: mappedPrimary,
            profileSummary
        },
        nextRules
    };
}

export function OptimizationQuestionnaire({
    isCompleted,
    onCompletedChange
}: {
    isCompleted: boolean;
    onCompletedChange: (completed: boolean) => void;
}) {
    const {
        rules,
        setRules,
        setAlgorithmSelected,
        setActiveCalendarSource
    } = useOptimization();

    const [answers, setAnswers] = useState<QuestionnaireAnswers>({
        q1BreakType: 'balanced_combination',
        q2Distribution: 'evenly_distributed',
        q3WorkingPeriods: 'balanced_working_periods',
        q4PrimaryGoal: 'max_total_days_off',
        q5Profile: 'balanced'
    });

    const [lastEvaluation, setLastEvaluation] = useState<QuestionnaireEvaluation | null>(null);
    const [isEditing, setIsEditing] = useState<boolean>(!isCompleted);
    const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setIsSubmitting(true);
        try {
            const { evaluation, nextRules } = evaluateQuestionnaire(answers, rules);
            setLastEvaluation(evaluation);
            setRules(nextRules);
            setAlgorithmSelected(evaluation.bestFitAlgorithm, true);
            setActiveCalendarSource(evaluation.bestFitAlgorithm);
            onCompletedChange(true);
            setIsEditing(false);
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleRetry = () => {
        setIsEditing(true);
    };

    if (!isEditing && isCompleted && lastEvaluation) {
        const meta = ALGORITHM_METADATA[lastEvaluation.bestFitAlgorithm];
        return (
            <div className="mb-10 max-w-5xl mx-auto p-5 md:p-6 rounded-3xl bg-gradient-to-br from-indigo-500/15 via-purple-500/10 to-emerald-500/10 border-2 border-indigo-500/35 shadow-lg backdrop-blur-sm">
                <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="space-y-1.5 max-w-3xl">
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="px-2.5 py-0.5 rounded-full text-xs font-extrabold uppercase tracking-wider bg-indigo-600 text-white">
                                Best-Fit Algorithm Selected
                            </span>
                            <span className="text-base md:text-lg font-extrabold text-indigo-700 dark:text-indigo-300">
                                {meta.name}
                            </span>
                        </div>
                        <p className="text-xs md:text-sm text-foreground/90 leading-relaxed">
                            {lastEvaluation.rationale}
                        </p>
                        <p className="text-[11px] text-muted-foreground font-medium">
                            {lastEvaluation.profileSummary}
                        </p>
                    </div>

                    <button
                        type="button"
                        onClick={handleRetry}
                        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs md:text-sm font-bold bg-white/80 dark:bg-black/40 text-indigo-700 dark:text-indigo-300 border border-indigo-500/40 hover:bg-indigo-500/15 transition-all shadow-sm shrink-0"
                    >
                        <RotateCcw className="w-4 h-4" />
                        Retry Questionnaire
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div className="mb-12 max-w-4xl mx-auto p-6 md:p-8 rounded-3xl bg-white/70 dark:bg-white/5 border-2 border-indigo-500/35 shadow-xl backdrop-blur-sm space-y-6">
            <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-indigo-500/20">
                <div className="space-y-1">
                    <div className="flex items-center gap-2">
                        <div className="p-2 rounded-xl bg-indigo-600 text-white shadow-sm">
                            <ClipboardList className="w-5 h-5" />
                        </div>
                        <h3 className="text-lg md:text-2xl font-extrabold text-foreground">
                            PTO Optimization Objectives Questionnaire
                        </h3>
                    </div>
                    <p className="text-xs md:text-sm text-muted-foreground">
                        Answer the 5 questions below to determine the best-fit optimization algorithm and load your personalized 2027 Singapore Calendar.
                    </p>
                </div>
                {isCompleted && (
                    <button
                        type="button"
                        onClick={() => setIsEditing(false)}
                        className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                    >
                        Keep Current Result →
                    </button>
                )}
            </div>

            <form onSubmit={e => void handleSubmit(e)} className="space-y-6">
                {/* Question 1 */}
                <div className="space-y-2.5">
                    <label className="block text-sm md:text-base font-bold text-foreground">
                        1. What type of breaks do you prefer?
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {Q1_OPTIONS.map(opt => {
                            const selected = answers.q1BreakType === opt.value;
                            return (
                                <label
                                    key={opt.value}
                                    className={`p-3 rounded-xl border text-xs md:text-sm cursor-pointer transition-all flex items-start gap-2.5 ${
                                        selected
                                            ? 'bg-indigo-600/15 border-indigo-500 font-semibold text-indigo-950 dark:text-indigo-100 shadow-sm'
                                            : 'bg-white/60 dark:bg-black/25 border-white/20 hover:border-indigo-500/40'
                                    }`}
                                >
                                    <input
                                        type="radio"
                                        name="q1BreakType"
                                        checked={selected}
                                        onChange={() =>
                                            setAnswers(prev => ({ ...prev, q1BreakType: opt.value }))
                                        }
                                        className="mt-0.5 text-indigo-600 focus:ring-indigo-500"
                                    />
                                    <span>{opt.label}</span>
                                </label>
                            );
                        })}
                    </div>
                </div>

                {/* Question 2 */}
                <div className="space-y-2.5">
                    <label className="block text-sm md:text-base font-bold text-foreground">
                        2. How would you prefer your breaks to be distributed throughout the year?
                    </label>
                    <div className="grid grid-cols-1 gap-2">
                        {Q2_OPTIONS.map(opt => {
                            const selected = answers.q2Distribution === opt.value;
                            return (
                                <label
                                    key={opt.value}
                                    className={`p-3 rounded-xl border text-xs md:text-sm cursor-pointer transition-all flex items-center gap-2.5 ${
                                        selected
                                            ? 'bg-indigo-600/15 border-indigo-500 font-semibold text-indigo-950 dark:text-indigo-100 shadow-sm'
                                            : 'bg-white/60 dark:bg-black/25 border-white/20 hover:border-indigo-500/40'
                                    }`}
                                >
                                    <input
                                        type="radio"
                                        name="q2Distribution"
                                        checked={selected}
                                        onChange={() =>
                                            setAnswers(prev => ({
                                                ...prev,
                                                q2Distribution: opt.value
                                            }))
                                        }
                                        className="text-indigo-600 focus:ring-indigo-500"
                                    />
                                    <span>{opt.label}</span>
                                </label>
                            );
                        })}
                    </div>
                </div>

                {/* Question 3 */}
                <div className="space-y-2.5">
                    <label className="block text-sm md:text-base font-bold text-foreground">
                        3. How would you prefer your working periods between breaks?
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {Q3_OPTIONS.map(opt => {
                            const selected = answers.q3WorkingPeriods === opt.value;
                            return (
                                <label
                                    key={opt.value}
                                    className={`p-3 rounded-xl border text-xs md:text-sm cursor-pointer transition-all flex items-start gap-2.5 ${
                                        selected
                                            ? 'bg-indigo-600/15 border-indigo-500 font-semibold text-indigo-950 dark:text-indigo-100 shadow-sm'
                                            : 'bg-white/60 dark:bg-black/25 border-white/20 hover:border-indigo-500/40'
                                    }`}
                                >
                                    <input
                                        type="radio"
                                        name="q3WorkingPeriods"
                                        checked={selected}
                                        onChange={() =>
                                            setAnswers(prev => ({
                                                ...prev,
                                                q3WorkingPeriods: opt.value
                                            }))
                                        }
                                        className="mt-0.5 text-indigo-600 focus:ring-indigo-500"
                                    />
                                    <span>{opt.label}</span>
                                </label>
                            );
                        })}
                    </div>
                </div>

                {/* Question 4 */}
                <div className="space-y-2.5">
                    <label className="block text-sm md:text-base font-bold text-foreground">
                        4. What is your primary objective when spending your PTO?
                    </label>
                    <div className="grid grid-cols-1 gap-2">
                        {Q4_OPTIONS.map(opt => {
                            const selected = answers.q4PrimaryGoal === opt.value;
                            return (
                                <label
                                    key={opt.value}
                                    className={`p-3 rounded-xl border text-xs md:text-sm cursor-pointer transition-all flex items-center gap-2.5 ${
                                        selected
                                            ? 'bg-indigo-600/15 border-indigo-500 font-semibold text-indigo-950 dark:text-indigo-100 shadow-sm'
                                            : 'bg-white/60 dark:bg-black/25 border-white/20 hover:border-indigo-500/40'
                                    }`}
                                >
                                    <input
                                        type="radio"
                                        name="q4PrimaryGoal"
                                        checked={selected}
                                        onChange={() =>
                                            setAnswers(prev => ({
                                                ...prev,
                                                q4PrimaryGoal: opt.value
                                            }))
                                        }
                                        className="text-indigo-600 focus:ring-indigo-500"
                                    />
                                    <span>{opt.label}</span>
                                </label>
                            );
                        })}
                    </div>
                </div>

                {/* Question 5 */}
                <div className="space-y-2.5">
                    <label className="block text-sm md:text-base font-bold text-foreground">
                        5. Which PTO optimization profile best describes your preference?
                    </label>
                    <div className="grid grid-cols-1 gap-2.5">
                        {Q5_OPTIONS.map(opt => {
                            const selected = answers.q5Profile === opt.value;
                            return (
                                <label
                                    key={opt.value}
                                    className={`p-3.5 rounded-xl border text-xs md:text-sm cursor-pointer transition-all flex items-start gap-2.5 ${
                                        selected
                                            ? 'bg-indigo-600/15 border-indigo-500 font-semibold text-indigo-950 dark:text-indigo-100 shadow-sm'
                                            : 'bg-white/60 dark:bg-black/25 border-white/20 hover:border-indigo-500/40'
                                    }`}
                                >
                                    <input
                                        type="radio"
                                        name="q5Profile"
                                        checked={selected}
                                        onChange={() =>
                                            setAnswers(prev => ({ ...prev, q5Profile: opt.value }))
                                        }
                                        className="mt-1 text-indigo-600 focus:ring-indigo-500"
                                    />
                                    <div>
                                        <span className="font-bold">{opt.title}</span> —{' '}
                                        <span className="font-normal">{opt.label}</span>
                                    </div>
                                </label>
                            );
                        })}
                    </div>
                </div>

                <div className="pt-3 border-t border-indigo-500/20 flex flex-wrap items-center justify-between gap-3">
                    <span className="text-xs text-muted-foreground flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                        Selects the best-fit optimization algorithm and loads your 2027 Calendar.
                    </span>

                    <button
                        type="submit"
                        disabled={isSubmitting}
                        className="inline-flex items-center gap-2 px-6 py-3 rounded-xl text-sm font-bold bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white shadow-lg shadow-indigo-500/25 transition-all"
                    >
                        {isSubmitting ? (
                            <>
                                <Loader2 className="w-4 h-4 animate-spin" />
                                Determining Best-Fit Algorithm...
                            </>
                        ) : (
                            <>
                                <Sparkles className="w-4 h-4" />
                                Submit & Load Best-Fit 2027 Calendar
                            </>
                        )}
                    </button>
                </div>
            </form>
        </div>
    );
}
