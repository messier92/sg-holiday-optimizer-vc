import { useMemo, useRef, useState, type ChangeEvent } from 'react';
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import {
    AlertCircle,
    BarChart3,
    CheckSquare,
    ClipboardList,
    Download,
    ExternalLink,
    Loader2,
    Play,
    RotateCcw,
    Sparkles,
    Square,
    Upload,
    XCircle
} from 'lucide-react';
import { getMaximizePTO } from '@/lib/maxleavealgorithm';
import {
    ALGORITHM_METADATA,
    PUBLIC_HOLIDAYS_2027,
    PUBLIC_HOLIDAY_PRESETS,
    analyzeBreaks,
    buildCalendarDays,
    extractICTPeriods,
    generateCandidateICTSchedules,
    generateSampleHolidayCSV,
    parseHolidayCSV,
    partitionLeaveIntoOffInLieuAndPTO,
    resolveSaturdayHolidays,
    solveCategoryConstrainedIntervals,
    type AlgorithmId,
    type BreakCategoryName,
    type PublicHoliday,
    type SaturdayHolidayMode
} from '@/core';
import { useOptimization, type AppRoute } from '@/context/OptimizationContext';
import {
    OptimizationQuestionnaire,
    type QuestionnaireEvaluation
} from './OptimizationQuestionnaire';
import { OptimizationRulesPanel } from './OptimizationRulesPanel';
import { ResultSummaryPanel } from './ResultSummaryPanel';

export { PUBLIC_HOLIDAYS_2027 };

function cn(...inputs: (string | undefined | null | false)[]) {
    return twMerge(clsx(inputs));
}

const MONTHS = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December'
];

const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

const ALL_ALGORITHMS: AlgorithmId[] = ['ilp', 'cpsat', 'dp', 'greedy', 'genetic'];

const BREAK_CATEGORIES: Array<{ key: BreakCategoryName; label: string }> = [
    { key: 'short', label: 'Short' },
    { key: 'medium', label: 'Medium' },
    { key: 'long', label: 'Long' },
    { key: 'extended', label: 'Extended' }
];

function getDaysInMonth(year: number, month: number) {
    return new Date(year, month + 1, 0).getDate();
}

function getFirstDayOfMonth(year: number, month: number) {
    return new Date(year, month, 1).getDay();
}

export interface SingaporeCalendarGridProps {
    year?: number;
    startDate: string;
    endDate: string;
    publicHolidays?: PublicHoliday[];
    ptoDates: string[];
    offInLieuDates?: string[];
    offInLieuLabels?: Record<string, string>;
    ictDates?: string[];
    availableICTQuota?: number;
    continuousBreakDates?: Set<string>;
    compact?: boolean;
}

/**
 * Shared 12-month Calendar visualization component reused across
 * the main page, individual algorithm pages, and the comparison view.
 */
export function SingaporeCalendarGrid({
    year = 2027,
    startDate,
    endDate,
    publicHolidays = PUBLIC_HOLIDAYS_2027,
    ptoDates,
    offInLieuDates = [],
    offInLieuLabels = {},
    ictDates = [],
    availableICTQuota,
    continuousBreakDates = new Set(),
    compact = false
}: SingaporeCalendarGridProps) {
    const ptoSet = useMemo(() => new Set(ptoDates), [ptoDates]);
    const offInLieuSet = useMemo(() => new Set(offInLieuDates), [offInLieuDates]);
    const ictSet = useMemo(() => new Set(ictDates), [ictDates]);

    const ictPeriods = useMemo(() => {
        if (ictDates.length === 0) return [];
        const calDays = buildCalendarDays(startDate, endDate, publicHolidays);
        return extractICTPeriods(calDays, ictDates);
    }, [startDate, endDate, publicHolidays, ictDates]);

    return (
        <div>
            <div className="text-center mb-6 text-xs md:text-sm flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
                <span>
                    <span className="inline-block mr-1.5 w-3 h-3 rounded-full bg-red-500/80 align-middle"></span>
                    Public Holiday
                </span>
                <span>
                    <span className="inline-block mr-1.5 w-3 h-3 rounded-full bg-indigo-500/20 align-middle"></span>
                    Weekend
                </span>
                <span>
                    <span className="inline-block mr-1.5 w-3 h-3 rounded-full bg-green-500/80 align-middle"></span>
                    PTO (Allocated / Suggested)
                </span>
                <span>
                    <span className="inline-block mr-1.5 w-3 h-3 rounded-full bg-gradient-to-br from-amber-300 via-yellow-400 to-amber-500 border border-amber-600/50 shadow-sm align-middle"></span>
                    Off-in-Lieu
                </span>
                <span>
                    <span className="inline-block mr-1.5 w-3 h-3 rounded-full bg-cyan-500 align-middle"></span>
                    Pre-Scheduled Absence (No PTO)
                </span>
                <span>
                    <span className="inline-block mr-1.5 w-3 h-3 rounded-full ring-2 ring-amber-400 bg-amber-400/20 align-middle"></span>
                    Combined Continuous Break
                </span>
            </div>

            {ictDates.length > 0 && (
                <div className="mb-6 p-3.5 rounded-2xl bg-cyan-500/10 border border-cyan-500/30 text-xs flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-cyan-800 dark:text-cyan-200 uppercase tracking-wider">
                            Pre-Scheduled Absences:
                        </span>
                        {ictPeriods.map(p => (
                            <span
                                key={p.periodNumber}
                                className="px-2.5 py-1 rounded-lg bg-cyan-600 text-white font-semibold shadow-sm"
                            >
                                Absence {p.periodNumber}: {p.startDate} → {p.endDate} ({p.duration}d)
                            </span>
                        ))}
                    </div>
                    <div className="font-semibold text-cyan-800 dark:text-cyan-200">
                        Total Blocked (No PTO): {ictDates.length} calendar days
                        {availableICTQuota !== undefined &&
                            ` • Remaining Quota: ${Math.max(0, availableICTQuota - ictDates.length)} calendar days`}
                    </div>
                </div>
            )}

            <div
                className={cn(
                    'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4',
                    compact ? 'gap-4' : 'gap-8'
                )}
            >
                {MONTHS.map((monthName, monthIndex) => {
                    const daysInMonth = getDaysInMonth(year, monthIndex);
                    const firstDay = getFirstDayOfMonth(year, monthIndex);
                    const days = Array.from({ length: daysInMonth }, (_, i) => i + 1);
                    const paddingDays = Array.from({ length: firstDay }, () => null);

                    return (
                        <div
                            key={monthName}
                            className={cn(
                                'bg-white/50 dark:bg-white/5 border border-white/20 backdrop-blur-sm rounded-3xl transition-all duration-300',
                                compact
                                    ? 'p-4'
                                    : 'p-6 hover:shadow-xl hover:-translate-y-1'
                            )}
                        >
                            <h3 className="text-xl font-bold mb-4 text-center">
                                {monthName}
                                {monthIndex === 11 && (
                                    <span className="block text-xs font-semibold text-indigo-600 dark:text-indigo-400 mt-0.5">
                                        + 1–7 Jan {year + 1} (New Year Week)
                                    </span>
                                )}
                            </h3>

                            <div className="grid grid-cols-7 gap-1 text-center mb-2">
                                {DAYS.map((day, index) => (
                                    <div
                                        key={`${day}-${index}`}
                                        className="text-xs font-semibold text-muted-foreground"
                                    >
                                        {day}
                                    </div>
                                ))}
                            </div>

                            <div className="grid grid-cols-7 gap-1 text-center text-sm">
                                {paddingDays.map((_, i) => (
                                    <div key={`pad-${i}`} />
                                ))}

                                {days.map((day, index) => {
                                    const dateStr = `${year}-${String(monthIndex + 1).padStart(
                                        2,
                                        '0'
                                    )}-${String(day).padStart(2, '0')}`;
                                    const holiday = publicHolidays.find(
                                        h => h.date === dateStr
                                    );
                                    const isOffInLieu = offInLieuSet.has(dateStr);
                                    const isPTO = !isOffInLieu && ptoSet.has(dateStr);
                                    const isICT = ictSet.has(dateStr);
                                    const isInContinuousBreak = continuousBreakDates.has(dateStr);
                                    const date = new Date(year, monthIndex, day);
                                    const isWeekend = date.getDay() === 0 || date.getDay() === 6;

                                    const isPast = dateStr < startDate;
                                    const isAfterEnd = dateStr > endDate;
                                    const isOutOfRange = isPast || isAfterEnd;
                                    const oilLabel = offInLieuLabels[dateStr] ?? 'Off-in-Lieu';

                                    return (
                                        <div
                                            key={`${day}-${index}`}
                                            className={cn(
                                                'aspect-square flex items-center justify-center rounded-lg transition-colors relative group cursor-default',
                                                isOutOfRange &&
                                                    'opacity-25 line-through cursor-not-allowed',
                                                !isOutOfRange &&
                                                    isInContinuousBreak &&
                                                    'ring-2 ring-amber-400/75 ring-offset-1 ring-offset-transparent',
                                                !isOutOfRange &&
                                                    isWeekend &&
                                                    !isICT &&
                                                    'bg-indigo-500/5 text-indigo-700 dark:text-indigo-300',
                                                !isOutOfRange && isICT
                                                    ? 'bg-cyan-500 text-white font-bold shadow-md shadow-cyan-500/25'
                                                    : !isOutOfRange && holiday
                                                      ? 'bg-red-500 text-white font-bold shadow-md shadow-red-500/20'
                                                      : !isOutOfRange && isOffInLieu
                                                        ? 'bg-gradient-to-br from-amber-300 via-yellow-400 to-amber-500 text-amber-950 font-bold shadow-md shadow-amber-500/30 border border-amber-500/50'
                                                        : !isOutOfRange && isPTO
                                                          ? 'bg-green-500 text-white font-bold shadow-md shadow-green-500/20'
                                                          : undefined
                                            )}
                                            title={
                                                isICT
                                                    ? holiday
                                                        ? `Pre-Scheduled Absence (${holiday.name})`
                                                        : 'Pre-Scheduled Absence / Blocked Travel (No PTO)'
                                                    : holiday?.name ??
                                                      (isOffInLieu
                                                          ? oilLabel
                                                          : isPTO
                                                            ? 'Allocated / Suggested PTO'
                                                            : isInContinuousBreak
                                                              ? 'Part of Continuous Break'
                                                              : undefined)
                                            }
                                        >
                                            {day}
                                            {(holiday || isOffInLieu || isPTO || isICT || isInContinuousBreak) &&
                                                !isOutOfRange && (
                                                    <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-2 py-1 text-xs bg-gray-900 text-white rounded opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap z-50 pointer-events-none">
                                                        {isICT
                                                            ? holiday
                                                                ? `Pre-Scheduled Absence (${holiday.name})`
                                                                : 'Pre-Scheduled Absence (No PTO)'
                                                            : holiday
                                                              ? holiday.name
                                                              : isOffInLieu
                                                                ? oilLabel
                                                                : isPTO
                                                                  ? 'Allocated PTO'
                                                                  : 'Continuous Break'}
                                                    </div>
                                                )}
                                        </div>
                                    );
                                })}
                            </div>

                            {/* Next 1 week after 31st December: 1 Jan 2028 – 7 Jan 2028 (1–2 Jan included in calculations; 3–7 Jan cosmetic) */}
                            {monthIndex === 11 && (() => {
                                const nextYear = year + 1;
                                const firstDayJan = getFirstDayOfMonth(nextYear, 0);
                                const janPaddingDays = Array.from({ length: firstDayJan }, () => null);
                                const janWeekDays = Array.from({ length: 7 }, (_, i) => i + 1);

                                return (
                                    <div className="mt-3 pt-3 border-t border-indigo-500/20">
                                        <div className="text-[11px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 text-center mb-2">
                                            January {nextYear} (1–7 Jan)
                                        </div>
                                        <div className="grid grid-cols-7 gap-1 text-center text-sm">
                                            {janPaddingDays.map((_, i) => (
                                                <div key={`jan-pad-${i}`} />
                                            ))}
                                            {janWeekDays.map(day => {
                                                const dateStr = `${nextYear}-01-${String(day).padStart(2, '0')}`;
                                                const nextYearHoliday = publicHolidays.find(
                                                    h => h.date === dateStr
                                                );
                                                const isNewYearNext = Boolean(nextYearHoliday);
                                                const isInContinuousBreak =
                                                    day <= 2 && continuousBreakDates.has(dateStr);
                                                const date = new Date(nextYear, 0, day);
                                                const isWeekend =
                                                    date.getDay() === 0 || date.getDay() === 6;

                                                return (
                                                    <div
                                                        key={`jan-${day}`}
                                                        className={cn(
                                                            'aspect-square flex items-center justify-center rounded-lg transition-colors relative group cursor-default',
                                                            isInContinuousBreak &&
                                                                'ring-2 ring-amber-400/75 ring-offset-1 ring-offset-transparent',
                                                            isNewYearNext
                                                                ? 'bg-gradient-to-br from-amber-300 via-yellow-400 to-amber-500 text-amber-950 font-bold shadow-md shadow-amber-500/30 border border-amber-500/50'
                                                                : isWeekend
                                                                  ? 'bg-indigo-500/5 text-indigo-700 dark:text-indigo-300'
                                                                  : undefined
                                                        )}
                                                        title={
                                                            nextYearHoliday?.name ??
                                                            (isInContinuousBreak
                                                                ? 'Part of Continuous Break'
                                                                : undefined)
                                                        }
                                                    >
                                                        {day}
                                                        {(isNewYearNext || isInContinuousBreak) && (
                                                            <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-2 py-1 text-xs bg-gray-900 text-white rounded opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap z-50 pointer-events-none">
                                                                {nextYearHoliday?.name ??
                                                                    'Continuous Break'}
                                                            </div>
                                                        )}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </div>
                                );
                            })()}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

export function Calendar() {
    const [showQuestionnaire, setShowQuestionnaire] = useState<boolean>(false);
    const [lastRecommendation, setLastRecommendation] = useState<QuestionnaireEvaluation | null>(
        null
    );
    const [csvErrors, setCsvErrors] = useState<string[]>([]);
    const [csvWarnings, setCsvWarnings] = useState<string[]>([]);
    const csvInputRef = useRef<HTMLInputElement | null>(null);

    const {
        startDate,
        endDate,
        publicHolidays,
        holidaySourceLabel,
        activePresetCode,
        isCustomHolidays,
        selectHolidayPreset,
        setCustomHolidays,
        resetPublicHolidays,
        duration,
        setDuration,
        selectedAlgorithms,
        toggleAlgorithm,
        selectedAlgorithmIds,
        rules,
        setRules,
        results,
        progressMap,
        isRunning,
        runningAlgorithms,
        runSelectedAlgorithms,
        runSingleAlgorithm,
        cancelOptimization,
        isResultStale,
        hasAnyStaleResults,
        activeCalendarSource,
        setActiveCalendarSource,
        navigate
    } = useOptimization();

    const year = Number(startDate.slice(0, 4)) || 2027;

    const handleCSVUpload = async (e: ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;

        if (!file.name.toLowerCase().endsWith('.csv')) {
            setCsvErrors(['Please upload a .csv file in the format ["Holiday","Date"] (DD-MM-YYYY).']);
            setCsvWarnings([]);
            return;
        }

        try {
            const text = await file.text();
            const parsed = parseHolidayCSV(text);
            if (parsed.errors.length > 0) {
                setCsvErrors(parsed.errors);
                setCsvWarnings(parsed.warnings);
                return;
            }
            setCsvErrors([]);
            setCsvWarnings(parsed.warnings);
            setCustomHolidays(
                parsed.holidays,
                `${file.name} (${parsed.holidays.length} holidays)`,
                parsed.detectedYear
            );
        } catch (err) {
            setCsvErrors([
                err instanceof Error ? err.message : 'Unable to read the selected CSV file.'
            ]);
            setCsvWarnings([]);
        }
    };

    const handleDownloadSampleCSV = () => {
        const csvContent = generateSampleHolidayCSV(publicHolidays);
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `public-holidays-${year}.csv`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    };

    const saturdayResolution = useMemo(
        () => resolveSaturdayHolidays(publicHolidays, rules.saturdayHolidays),
        [publicHolidays, rules.saturdayHolidays]
    );

    const setSaturdayHolidayMode = (holidayDate: string, mode: SaturdayHolidayMode) => {
        setRules(prev => {
            const currentMode = prev.saturdayHolidays?.[holidayDate] ?? 'none';
            const nextMode: SaturdayHolidayMode =
                mode === 'none' ? 'none' : currentMode === mode ? 'none' : mode;
            return {
                ...prev,
                saturdayHolidays: {
                    ...(prev.saturdayHolidays ?? {}),
                    [holidayDate]: nextMode
                }
            };
        });
    };

    const {
        legacyPTODates,
        legacyOffInLieuDates,
        legacyICTDates,
        requiredWorkingDaysCount,
        creditedOilCount,
        eligibleWorkingDaysCount
    } = useMemo(() => {
        const calDays = buildCalendarDays(
            startDate,
            endDate,
            publicHolidays,
            rules.restrictions,
            rules.ict,
            rules.saturdayHolidays
        );
        const candidateICTSchedules = generateCandidateICTSchedules(calDays, {
            startDate,
            endDate,
            ptoAllowance: duration,
            publicHolidays,
            rules
        });
        const defaultICTDates = candidateICTSchedules[0] ?? [];
        const excludedDates = new Set<string>(defaultICTDates);
        const requiredDates = new Set<string>();
        const fixedOilDatesInRange: string[] = [];
        let eligibleWorking = 0;

        for (const d of calDays) {
            if (d.isEligibleWorkingDay && !d.isBlackout && !excludedDates.has(d.date)) {
                eligibleWorking++;
            }
            if (d.isBlackout) {
                excludedDates.add(d.date);
            }
            if (d.isRequiredPTO) {
                requiredDates.add(d.date);
            }
            if (d.isFixedOffInLieu) {
                fixedOilDatesInRange.push(d.date);
            }
        }

        const effectiveHolidaysForLegacy = [
            ...publicHolidays,
            ...Array.from(saturdayResolution.fixedOffInLieuMap.entries()).map(([d, label]) => ({
                date: d,
                name: label
            }))
        ];
        const creditedOilEarnDates = saturdayResolution.creditedOffInLieuHolidays.map(
            c => c.earnDate
        );

        const availableBudget = Math.max(0, duration - rules.allocation.reservePTODays);
        const hasActiveBreakPermutation = (
            ['short', 'medium', 'long', 'extended'] as const
        ).some(c => rules.breakDuration[c].enabled && rules.breakDuration[c].minCount > 0);

        const categoryConstrainedLeave = hasActiveBreakPermutation
            ? solveCategoryConstrainedIntervals(
                  calDays,
                  {
                      startDate,
                      endDate,
                      ptoAllowance: duration,
                      publicHolidays,
                      rules
                  },
                  defaultICTDates,
                  true
              )
            : null;

        const rawLegacyLeave =
            categoryConstrainedLeave ??
            getMaximizePTO(
                startDate,
                availableBudget,
                effectiveHolidaysForLegacy,
                endDate,
                excludedDates,
                requiredDates,
                creditedOilEarnDates,
                rules.breakDuration.minContinuousBreakDuration ?? 4
            );
        const { creditedOILDates, regularPTODates } = partitionLeaveIntoOffInLieuAndPTO(
            rawLegacyLeave,
            publicHolidays,
            rules.saturdayHolidays
        );

        return {
            legacyPTODates: regularPTODates,
            legacyOffInLieuDates: Array.from(
                new Set([...fixedOilDatesInRange, ...creditedOILDates])
            ).sort(),
            legacyICTDates: defaultICTDates,
            requiredWorkingDaysCount: requiredDates.size,
            creditedOilCount: creditedOilEarnDates.length,
            eligibleWorkingDaysCount: eligibleWorking
        };
    }, [startDate, endDate, publicHolidays, duration, rules, saturdayResolution]);

    const sliderMax = Math.max(
        40,
        Math.min(
            eligibleWorkingDaysCount || 365,
            Math.max(40, Math.ceil((duration + 10) / 10) * 10)
        )
    );

    const remainingPTO = Math.max(
        0,
        duration - rules.allocation.reservePTODays + creditedOilCount - requiredWorkingDaysCount
    );

    // Determine which PTO dates, Off-in-Lieu dates, ICT dates, and continuous break dates to render on the main calendar
    const activeAlgoResult =
        activeCalendarSource !== 'legacy' && !isResultStale(activeCalendarSource)
            ? results[activeCalendarSource]
            : undefined;

    const displayedPTODates = activeAlgoResult
        ? activeAlgoResult.selectedPTODates
        : legacyPTODates;

    const displayedOffInLieuDates = activeAlgoResult
        ? activeAlgoResult.selectedOffInLieuDates
        : legacyOffInLieuDates;

    const offInLieuLabels = useMemo(() => {
        const labels: Record<string, string> = {};
        for (const [dateStr, label] of saturdayResolution.fixedOffInLieuMap.entries()) {
            labels[dateStr] = label;
        }
        for (const d of displayedOffInLieuDates) {
            if (!labels[d]) {
                labels[d] = 'Off-in-Lieu (Credited from Saturday Public Holiday)';
            }
        }
        return labels;
    }, [saturdayResolution, displayedOffInLieuDates]);

    const displayedICTDates = activeAlgoResult
        ? activeAlgoResult.selectedICTDates
        : legacyICTDates;

    const continuousBreakDates = useMemo(() => {
        if (activeAlgoResult) {
            return new Set(activeAlgoResult.continuousBreakDates);
        }
        const calDays = buildCalendarDays(
            startDate,
            endDate,
            publicHolidays,
            rules.restrictions,
            rules.ict,
            rules.saturdayHolidays
        );
        const { continuousBreakDates: legacyBreakDates } = analyzeBreaks(
            calDays,
            [...legacyPTODates, ...legacyOffInLieuDates],
            rules.breakDuration,
            legacyICTDates
        );
        return new Set(legacyBreakDates);
    }, [
        activeAlgoResult,
        startDate,
        endDate,
        publicHolidays,
        legacyPTODates,
        legacyOffInLieuDates,
        legacyICTDates,
        rules
    ]);

    const freshResultIds = ALL_ALGORITHMS.filter(
        id => results[id] && !isResultStale(id)
    );

    return (
        <section id="calendar" className="py-24 bg-background relative overflow-hidden">
            <div className="container mx-auto px-6 relative z-10">
                <div className="text-center mb-10">
                    <h2 className="text-3xl md:text-5xl font-bold mb-6 bg-clip-text text-transparent bg-gradient-to-r from-indigo-500 to-purple-500">
                        {year} Calendar
                    </h2>
                    <p className="text-muted-foreground text-lg max-w-2xl mx-auto">
                        Plan your holidays around {isCustomHolidays ? 'your uploaded public holidays' : 'these official dates'}.
                    </p>
                </div>

                {/* Active Calendar Visualization Mode Switcher (GA loaded by default) */}
                <div className="mb-8 flex flex-wrap items-center justify-center gap-2">
                    <span className="text-xs font-semibold text-muted-foreground mr-1">
                        Visualizing on Calendar:
                    </span>
                    {ALL_ALGORITHMS.map(id => {
                        const res = results[id];
                        const stale = isResultStale(id);
                        const isAlgoRunning = runningAlgorithms[id];
                        if (!res && !isAlgoRunning) return null;
                        const meta = ALGORITHM_METADATA[id];
                        return (
                            <button
                                key={id}
                                type="button"
                                onClick={() => setActiveCalendarSource(id)}
                                className={cn(
                                    'px-3 py-1.5 rounded-full text-xs font-semibold transition-all border inline-flex items-center gap-1.5',
                                    activeCalendarSource === id
                                        ? 'bg-emerald-600 text-white border-emerald-600 shadow-md shadow-emerald-500/20'
                                        : 'bg-white/50 dark:bg-white/5 border-white/20 hover:bg-emerald-500/10'
                                )}
                            >
                                {isAlgoRunning && !res ? (
                                    <>
                                        <Loader2 className="w-3 h-3 animate-spin" />
                                        {meta.shortName}: Optimizing...
                                    </>
                                ) : stale ? (
                                    `${meta.shortName}: Refreshing...`
                                ) : (
                                    `${meta.shortName}: ${res!.totalCalendarDaysOff}d off (${res!.totalPTOConsumed} PTO)`
                                )}
                            </button>
                        );
                    })}
                    <button
                        type="button"
                        onClick={() => setActiveCalendarSource('legacy')}
                        className={cn(
                            'px-3 py-1.5 rounded-full text-xs font-semibold transition-all border',
                            activeCalendarSource === 'legacy'
                                ? 'bg-indigo-600 text-white border-indigo-600 shadow-md shadow-indigo-500/20'
                                : 'bg-white/50 dark:bg-white/5 border-white/20 hover:bg-indigo-500/10'
                        )}
                    >
                        Quick Planner ({legacyPTODates.length} PTO)
                    </button>
                    {runningAlgorithms.genetic && activeCalendarSource === 'genetic' && results.genetic && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            Updating GA...
                        </span>
                    )}
                </div>

                <SingaporeCalendarGrid
                    year={year}
                    startDate={startDate}
                    endDate={endDate}
                    publicHolidays={publicHolidays}
                    ptoDates={displayedPTODates}
                    offInLieuDates={displayedOffInLieuDates}
                    offInLieuLabels={offInLieuLabels}
                    ictDates={displayedICTDates}
                    continuousBreakDates={continuousBreakDates}
                />

                {/* Main Enhanced PTO Widget */}
                <div className="mt-16 max-w-6xl mx-auto p-6 md:p-8 rounded-2xl bg-white/50 dark:bg-white/5 border border-white/20 backdrop-blur-sm">
                    {/* Section 2A: Algorithm Selection Checkboxes ABOVE Start Date / End Date */}
                    <div className="mb-8 p-5 rounded-2xl bg-gradient-to-br from-indigo-500/10 via-purple-500/5 to-transparent border border-indigo-500/20">
                        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                            <div>
                                <h3 className="text-base md:text-lg font-bold flex items-center gap-2">
                                    <Sparkles className="w-4 h-4 text-indigo-500" />
                                    Optimization Algorithms
                                </h3>
                                <p className="text-xs text-muted-foreground">
                                    Select one or more algorithms to configure, execute, and compare using your shared date range and PTO allowance below.
                                </p>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() => setShowQuestionnaire(prev => !prev)}
                                    className={cn(
                                        'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border transition-all',
                                        showQuestionnaire
                                            ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                                            : 'bg-white/70 dark:bg-black/30 text-indigo-700 dark:text-indigo-300 border-indigo-500/35 hover:bg-indigo-500/15'
                                    )}
                                >
                                    <ClipboardList className="w-3.5 h-3.5" />
                                    {showQuestionnaire ? 'Hide Questionnaire' : 'Help Me Choose (Questionnaire)'}
                                </button>
                                <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 border border-indigo-500/30">
                                    {selectedAlgorithmIds.length} of 5 selected
                                </span>
                            </div>
                        </div>

                        {lastRecommendation && !showQuestionnaire && (
                            <div className="mb-4 p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs flex flex-wrap items-center justify-between gap-2">
                                <div className="space-y-0.5">
                                    <span className="font-bold text-emerald-800 dark:text-emerald-200">
                                        Questionnaire Recommendation:{' '}
                                        {ALGORITHM_METADATA[lastRecommendation.bestFitAlgorithm].name}
                                    </span>
                                    <span className="block text-[11px] text-muted-foreground">
                                        {lastRecommendation.profileSummary}
                                    </span>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setShowQuestionnaire(true)}
                                    className="px-2.5 py-1 rounded-lg bg-white/70 dark:bg-black/30 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 font-semibold hover:bg-emerald-500/15"
                                >
                                    Retake
                                </button>
                            </div>
                        )}

                        {showQuestionnaire && (
                            <div className="mb-5">
                                <OptimizationQuestionnaire
                                    onClose={() => setShowQuestionnaire(false)}
                                    onSubmitted={ev => setLastRecommendation(ev)}
                                />
                            </div>
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                            {ALL_ALGORITHMS.map(id => {
                                const meta = ALGORITHM_METADATA[id];
                                const checked = selectedAlgorithms[id];
                                const isAlgoRunning = runningAlgorithms[id];
                                const hasRes = !!results[id];
                                const stale = isResultStale(id);

                                return (
                                    <div
                                        key={id}
                                        className={cn(
                                            'p-3 rounded-xl border transition-all flex items-center justify-between gap-2',
                                            checked
                                                ? 'bg-indigo-500/10 border-indigo-500/40 shadow-sm'
                                                : 'bg-white/40 dark:bg-black/20 border-white/10 opacity-75 hover:opacity-100'
                                        )}
                                    >
                                        <label className="flex items-center gap-2.5 cursor-pointer flex-1 min-w-0">
                                            <input
                                                type="checkbox"
                                                checked={checked}
                                                onChange={() => toggleAlgorithm(id)}
                                                className="sr-only"
                                            />
                                            {checked ? (
                                                <CheckSquare className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                                            ) : (
                                                <Square className="w-4 h-4 text-muted-foreground shrink-0" />
                                            )}
                                            <div className="truncate">
                                                <span className="text-xs font-bold block truncate">
                                                    {meta.name}
                                                </span>
                                                <span className="text-[10px] text-muted-foreground">
                                                    {isAlgoRunning
                                                        ? 'Running...'
                                                        : hasRes
                                                            ? stale
                                                                ? 'Result stale (settings changed)'
                                                                : `${results[id]!.status.toUpperCase()} • ${results[id]!.totalCalendarDaysOff}d off`
                                                            : meta.isExactCapable
                                                                ? 'Exact solver'
                                                                : 'Heuristic solver'}
                                                </span>
                                            </div>
                                        </label>

                                        {checked && (
                                            <button
                                                type="button"
                                                onClick={() => navigate(meta.route as AppRoute)}
                                                className="p-1.5 rounded-lg text-indigo-600 dark:text-indigo-300 hover:bg-indigo-500/20 transition-colors shrink-0"
                                                title={`Open ${meta.name} dedicated page`}
                                            >
                                                <ExternalLink className="w-3.5 h-3.5" />
                                            </button>
                                        )}
                                    </div>
                                );
                            })}
                        </div>

                        {selectedAlgorithmIds.length === 0 && (
                            <div className="mt-3 p-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-red-700 dark:text-red-300 text-xs flex items-center gap-2">
                                <AlertCircle className="w-4 h-4 shrink-0" />
                                <span>
                                    Select at least one optimization algorithm above to enable execution.
                                </span>
                            </div>
                        )}

                        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-white/10">
                            <div className="flex flex-wrap items-center gap-2">
                                <button
                                    type="button"
                                    disabled={selectedAlgorithmIds.length === 0 || isRunning}
                                    onClick={() => void runSelectedAlgorithms()}
                                    className={cn(
                                        'inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs md:text-sm font-bold transition-all',
                                        selectedAlgorithmIds.length === 0 || isRunning
                                            ? 'bg-neutral-300 dark:bg-zinc-800 text-muted-foreground cursor-not-allowed'
                                            : 'bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white shadow-lg shadow-indigo-500/25'
                                    )}
                                >
                                    {isRunning ? (
                                        <>
                                            <Loader2 className="w-4 h-4 animate-spin" />
                                            Running Selected ({selectedAlgorithmIds.length})...
                                        </>
                                    ) : (
                                        <>
                                            <Play className="w-4 h-4" />
                                            Run Selected Algorithms ({selectedAlgorithmIds.length})
                                        </>
                                    )}
                                </button>

                                {isRunning && (
                                    <button
                                        type="button"
                                        onClick={cancelOptimization}
                                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-red-500/15 text-red-600 dark:text-red-300 border border-red-500/30 hover:bg-red-500/25"
                                    >
                                        <XCircle className="w-4 h-4" />
                                        Cancel
                                    </button>
                                )}

                                {selectedAlgorithmIds.length > 1 && (
                                    <button
                                        type="button"
                                        onClick={() => navigate('/algorithms/compare')}
                                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-purple-500/15 text-purple-700 dark:text-purple-300 border border-purple-500/30 hover:bg-purple-500/25 transition-colors"
                                    >
                                        <BarChart3 className="w-4 h-4" />
                                        Compare Selected ({selectedAlgorithmIds.length})
                                    </button>
                                )}
                            </div>

                            {hasAnyStaleResults && (
                                <span className="text-xs text-amber-600 dark:text-amber-400 font-medium">
                                    Configuration updated — click &ldquo;Run Selected Algorithms&rdquo; to refresh results.
                                </span>
                            )}
                        </div>

                        {/* Live Execution Progress */}
                        {isRunning && (
                            <div className="mt-3 space-y-2">
                                {selectedAlgorithmIds
                                    .filter(id => runningAlgorithms[id] || progressMap[id])
                                    .map(id => {
                                        const prog = progressMap[id];
                                        if (!prog) return null;
                                        return (
                                            <div key={id} className="text-xs space-y-1">
                                                <div className="flex justify-between">
                                                    <span className="font-semibold">
                                                        {ALGORITHM_METADATA[id].shortName}:{' '}
                                                        {prog.phase}
                                                    </span>
                                                    <span>{prog.percent}%</span>
                                                </div>
                                                <div className="w-full h-1.5 bg-neutral-200 dark:bg-zinc-800 rounded-full overflow-hidden">
                                                    <div
                                                        className="h-full bg-indigo-500 transition-all duration-200"
                                                        style={{ width: `${prog.percent}%` }}
                                                    />
                                                </div>
                                            </div>
                                        );
                                    })}
                            </div>
                        )}
                    </div>

                    {/* Public Holidays Preset & CSV Upload Bar */}
                    <div className="mb-6 p-4 rounded-2xl bg-white/60 dark:bg-black/25 border border-indigo-500/20 flex flex-col gap-3">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="space-y-0.5">
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className="text-sm font-bold text-foreground">
                                        Public Holidays
                                    </span>
                                    <span
                                        className={cn(
                                            'px-2.5 py-0.5 rounded-full text-[11px] font-semibold border',
                                            isCustomHolidays
                                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                                                : 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 border-indigo-500/25'
                                        )}
                                    >
                                        {holidaySourceLabel}
                                    </span>
                                </div>
                                <p className="text-[11px] text-muted-foreground">
                                    Pick a built-in country preset or upload a <code className="px-1 py-0.5 rounded bg-neutral-200/70 dark:bg-white/10">.csv</code> file in format{' '}
                                    <code className="px-1 py-0.5 rounded bg-neutral-200/70 dark:bg-white/10">&quot;Holiday&quot;,&quot;Date&quot;</code>{' '}
                                    with dates in <strong>DD-MM-YYYY</strong> (parsed locally in your browser).
                                </p>
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                                <label htmlFor="holiday-preset-select" className="sr-only">
                                    Country Holiday Preset
                                </label>
                                <select
                                    id="holiday-preset-select"
                                    value={activePresetCode ?? '__custom__'}
                                    onChange={e => {
                                        const code = e.target.value;
                                        if (code === '__custom__') return;
                                        setCsvErrors([]);
                                        setCsvWarnings([]);
                                        selectHolidayPreset(code);
                                    }}
                                    className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-white dark:bg-zinc-900 border border-indigo-500/30 text-foreground focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                >
                                    {Object.entries(PUBLIC_HOLIDAY_PRESETS).map(([code, preset]) => (
                                        <option key={code} value={code}>
                                            {preset.name} ({preset.year})
                                        </option>
                                    ))}
                                    {isCustomHolidays && (
                                        <option value="__custom__" disabled>
                                            Custom CSV uploaded
                                        </option>
                                    )}
                                </select>
                                <input
                                    ref={csvInputRef}
                                    type="file"
                                    accept=".csv,text/csv"
                                    onChange={e => void handleCSVUpload(e)}
                                    className="hidden"
                                />
                                <button
                                    type="button"
                                    onClick={() => csvInputRef.current?.click()}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-indigo-600 text-white hover:bg-indigo-500 transition-colors shadow-sm"
                                >
                                    <Upload className="w-3.5 h-3.5" />
                                    Upload CSV
                                </button>
                                <button
                                    type="button"
                                    onClick={handleDownloadSampleCSV}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white/70 dark:bg-white/10 border border-indigo-500/25 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/10 transition-colors"
                                >
                                    <Download className="w-3.5 h-3.5" />
                                    Sample CSV
                                </button>
                                {(isCustomHolidays || activePresetCode !== 'SG') && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            resetPublicHolidays();
                                            setCsvErrors([]);
                                            setCsvWarnings([]);
                                        }}
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-500/15 border border-amber-500/35 text-amber-800 dark:text-amber-200 hover:bg-amber-500/25 transition-colors"
                                    >
                                        <RotateCcw className="w-3.5 h-3.5" />
                                        Reset to SG 2027
                                    </button>
                                )}
                            </div>
                        </div>

                        {csvErrors.length > 0 && (
                            <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-700 dark:text-red-300 text-xs space-y-1">
                                <div className="font-bold flex items-center gap-1.5">
                                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                                    CSV Upload Failed (current holidays unchanged):
                                </div>
                                <ul className="list-disc list-inside space-y-0.5 pl-1">
                                    {csvErrors.slice(0, 6).map((err, i) => (
                                        <li key={i}>{err}</li>
                                    ))}
                                    {csvErrors.length > 6 && (
                                        <li>...and {csvErrors.length - 6} more error(s).</li>
                                    )}
                                </ul>
                            </div>
                        )}

                        {csvWarnings.length > 0 && (
                            <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 text-xs space-y-0.5">
                                {csvWarnings.slice(0, 4).map((w, i) => (
                                    <div key={i}>{w}</div>
                                ))}
                                {csvWarnings.length > 4 && (
                                    <div>...and {csvWarnings.length - 4} more warning(s).</div>
                                )}
                            </div>
                        )}
                    </div>

                    {/* Section 2B: Annual PTO Allowance Slider, Break Duration Rules, and Saturday Public Holidays (Off-in-Lieu) */}
                    <div className="grid grid-cols-1 lg:grid-cols-[1.1fr_0.9fr_1.1fr] gap-5">
                        <div className="p-6 rounded-2xl bg-white/60 dark:bg-black/25 border border-indigo-500/20 shadow-sm flex flex-col justify-between space-y-5">
                            <div className="space-y-4">
                                <div className="flex items-center justify-between gap-3">
                                    <div>
                                        <label
                                            htmlFor="duration-input"
                                            className="text-base font-bold text-foreground block"
                                        >
                                            Total PTO Days
                                        </label>
                                        <span className="text-xs text-muted-foreground">
                                            Annual Paid Time Off allowance for {year} (uncapped)
                                        </span>
                                    </div>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                        <input
                                            id="duration-input"
                                            type="number"
                                            min={0}
                                            step={1}
                                            value={duration}
                                            onChange={e =>
                                                setDuration(
                                                    e.target.value === ''
                                                        ? 0
                                                        : Math.max(0, Number(e.target.value) || 0)
                                                )
                                            }
                                            className="w-20 px-2.5 py-1.5 rounded-xl bg-white dark:bg-black/40 border border-indigo-500/40 text-xl font-extrabold text-indigo-600 dark:text-indigo-400 text-center focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                        />
                                        <span className="text-sm font-bold text-indigo-600 dark:text-indigo-400">
                                            days
                                        </span>
                                    </div>
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                                    <div className="p-2.5 rounded-xl bg-white/70 dark:bg-black/30 border border-white/15">
                                        <span className="text-muted-foreground block">
                                            Required PTO (ranges)
                                        </span>
                                        <span className="text-sm font-bold text-emerald-600 dark:text-emerald-400">
                                            {requiredWorkingDaysCount} days
                                        </span>
                                    </div>
                                    <div className="p-2.5 rounded-xl bg-white/70 dark:bg-black/30 border border-white/15">
                                        <span className="text-muted-foreground block">
                                            Credited Off-in-Lieu
                                        </span>
                                        <span className="text-sm font-bold text-amber-600 dark:text-amber-400">
                                            +{creditedOilCount} day{creditedOilCount === 1 ? '' : 's'}
                                        </span>
                                    </div>
                                    <div className="p-2.5 rounded-xl bg-white/70 dark:bg-black/30 border border-white/15">
                                        <span className="text-muted-foreground block">
                                            Available for suggestions
                                        </span>
                                        <span className="text-sm font-bold text-green-600 dark:text-green-400">
                                            {remainingPTO} days
                                        </span>
                                    </div>
                                </div>
                            </div>

                            <div>
                                <input
                                    id="duration-slider"
                                    type="range"
                                    min="0"
                                    max={sliderMax}
                                    value={Math.min(duration, sliderMax)}
                                    onChange={e => setDuration(Number(e.target.value))}
                                    className="w-full h-2.5 bg-neutral-200 dark:bg-zinc-700 rounded-lg appearance-none cursor-pointer accent-indigo-600 dark:accent-indigo-500"
                                />
                                <div className="flex justify-between mt-1.5 text-xs text-muted-foreground font-medium">
                                    <span>0d</span>
                                    <span>{Math.round(sliderMax * 0.25)}d</span>
                                    <span>{Math.round(sliderMax * 0.5)}d</span>
                                    <span>{Math.round(sliderMax * 0.75)}d</span>
                                    <span>{sliderMax}d</span>
                                </div>
                            </div>
                        </div>

                        {/* Compact Break Duration Rules Widget */}
                        <div className="p-5 rounded-2xl bg-white/60 dark:bg-black/25 border border-indigo-500/20 shadow-sm flex flex-col justify-between space-y-3">
                            <div className="space-y-3">
                                <div className="flex items-center justify-between gap-2">
                                    <h4 className="text-sm font-bold text-foreground">
                                        Break Duration Rules
                                    </h4>
                                    <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-indigo-500/10 text-indigo-600 dark:text-indigo-300">
                                        cal. days
                                    </span>
                                </div>

                                <div className="p-2.5 rounded-xl bg-amber-500/10 dark:bg-amber-500/15 border border-amber-500/30 flex items-center justify-between gap-2">
                                    <label
                                        htmlFor="min-continuous-break-duration"
                                        className="text-xs font-semibold text-amber-950 dark:text-amber-200 leading-tight"
                                    >
                                        Min. continuous break
                                    </label>
                                    <div className="flex items-center gap-1 shrink-0">
                                        <input
                                            id="min-continuous-break-duration"
                                            type="number"
                                            min={2}
                                            max={30}
                                            value={rules.breakDuration.minContinuousBreakDuration ?? 4}
                                            onChange={e => {
                                                const nextMinCont = Math.max(
                                                    2,
                                                    Math.min(30, Number(e.target.value) || 4)
                                                );
                                                setRules(prev => ({
                                                    ...prev,
                                                    breakDuration: {
                                                        ...prev.breakDuration,
                                                        minContinuousBreakDuration: nextMinCont
                                                    }
                                                }));
                                            }}
                                            className="w-14 px-2 py-1 rounded-lg bg-white dark:bg-black/40 border border-amber-500/40 font-bold text-xs text-center focus:outline-none focus:ring-2 focus:ring-amber-500"
                                        />
                                        <span className="text-[11px] font-medium text-amber-900 dark:text-amber-200">
                                            d+
                                        </span>
                                    </div>
                                </div>

                                <div className="grid grid-cols-2 gap-2">
                                    {BREAK_CATEGORIES.map(({ key, label }) => {
                                        const catRule = rules.breakDuration[key];
                                        return (
                                            <div
                                                key={key}
                                                className="px-2.5 py-2 rounded-xl bg-white/70 dark:bg-black/30 border border-white/15 flex items-center justify-between gap-1.5"
                                            >
                                                <label
                                                    htmlFor={`break-def-${key}`}
                                                    className="text-xs font-medium text-foreground"
                                                >
                                                    {label}
                                                </label>
                                                <div className="flex items-center gap-1 shrink-0">
                                                    <input
                                                        id={`break-def-${key}`}
                                                        type="number"
                                                        min={1}
                                                        max={60}
                                                        value={catRule.minDuration}
                                                        onChange={e =>
                                                            setRules(prev => ({
                                                                ...prev,
                                                                breakDuration: {
                                                                    ...prev.breakDuration,
                                                                    [key]: {
                                                                        ...prev.breakDuration[key],
                                                                        minDuration: Math.max(
                                                                            1,
                                                                            Number(e.target.value)
                                                                        )
                                                                    }
                                                                }
                                                            }))
                                                        }
                                                        className="w-12 px-1.5 py-1 rounded-lg bg-white dark:bg-black/40 border border-neutral-300 dark:border-white/20 text-xs font-semibold text-center focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                                    />
                                                    <span className="text-[10px] text-muted-foreground">
                                                        d
                                                    </span>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>

                            <p className="text-[10px] text-muted-foreground text-center">
                                Includes weekends &amp; public holidays
                            </p>
                        </div>

                        {/* Saturday Public Holidays (Off-in-Lieu) Container */}
                        <div className="bg-amber-500/5 dark:bg-amber-500/10 rounded-2xl p-6 border border-amber-500/30 shadow-sm flex flex-col justify-between space-y-3">
                            <div>
                                <div className="flex items-center justify-between gap-2 mb-1">
                                    <h4 className="text-sm font-bold text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
                                        <span className="inline-block w-2.5 h-2.5 rounded-full bg-gradient-to-br from-amber-300 via-yellow-400 to-amber-500 border border-amber-600/50"></span>
                                        Saturday Public Holidays (Off-in-Lieu)
                                    </h4>
                                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-800 dark:text-amber-200">
                                        {saturdayResolution.saturdayHolidayItems.length} in {year}
                                    </span>
                                </div>
                                <p className="text-[11px] text-muted-foreground leading-snug">
                                    Select at most one option per Saturday holiday. Credited Off-in-Lieu days are added to your PTO pool for use strictly after the holiday date and are prioritised before regular PTOs.
                                </p>
                            </div>

                            <div className="space-y-2.5">
                                {saturdayResolution.saturdayHolidayItems.length === 0 ? (
                                    <div className="p-3 rounded-lg bg-white/50 dark:bg-black/20 border border-dashed border-amber-500/30 text-xs text-muted-foreground text-center">
                                        Not applicable — no Saturday public holidays in {year}.
                                    </div>
                                ) : (
                                    saturdayResolution.saturdayHolidayItems.map(item => {
                                        const isNextWorkDay = item.mode === 'next_working_day';
                                        const isCreditOil = item.mode === 'credit_oil';
                                        const isNotApplicable = item.mode === 'none';
                                        const nextWorkDow =
                                            new Date(`${item.nextWorkingDay}T00:00:00Z`).getUTCDay() ===
                                            1
                                                ? 'Mon'
                                                : 'Tue';

                                        return (
                                            <div
                                                key={item.date}
                                                className="p-2.5 rounded-lg bg-white/60 dark:bg-black/25 border border-amber-500/25 space-y-1.5"
                                            >
                                                <div className="flex items-center justify-between gap-2">
                                                    <span className="text-xs font-bold text-foreground">
                                                        {item.name}
                                                    </span>
                                                    <span className="text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                                                        Sat, {item.date}
                                                    </span>
                                                </div>

                                                <div className="space-y-1 text-[11px]">
                                                    <label className="flex items-start gap-2 cursor-pointer select-none">
                                                        <input
                                                            type="checkbox"
                                                            checked={isNextWorkDay}
                                                            onChange={() =>
                                                                setSaturdayHolidayMode(
                                                                    item.date,
                                                                    'next_working_day'
                                                                )
                                                            }
                                                            className="mt-0.5 rounded border-amber-400 text-amber-600 focus:ring-amber-500"
                                                        />
                                                        <span>
                                                            Following work day ({nextWorkDow},{' '}
                                                            <strong>{item.nextWorkingDay}</strong>)
                                                        </span>
                                                    </label>

                                                    <label className="flex items-start gap-2 cursor-pointer select-none">
                                                        <input
                                                            type="checkbox"
                                                            checked={isCreditOil}
                                                            onChange={() =>
                                                                setSaturdayHolidayMode(
                                                                    item.date,
                                                                    'credit_oil'
                                                                )
                                                            }
                                                            className="mt-0.5 rounded border-amber-400 text-amber-600 focus:ring-amber-500"
                                                        />
                                                        <span>
                                                            Credit as Off-in-Lieu (+1 pool day after{' '}
                                                            <strong>{item.date}</strong>)
                                                        </span>
                                                    </label>

                                                    <label className="flex items-start gap-2 cursor-pointer select-none text-muted-foreground">
                                                        <input
                                                            type="checkbox"
                                                            checked={isNotApplicable}
                                                            onChange={() =>
                                                                setSaturdayHolidayMode(
                                                                    item.date,
                                                                    'none'
                                                                )
                                                            }
                                                            className="mt-0.5 rounded border-amber-400 text-amber-600 focus:ring-amber-500"
                                                        />
                                                        <span>Not applicable</span>
                                                    </label>
                                                </div>
                                            </div>
                                        );
                                    })
                                )}
                            </div>
                        </div>
                    </div>

                    {/* Date Restrictions & ICT Periods */}
                    <OptimizationRulesPanel />
                </div>

                {/* Inline Algorithm Results & Comparison Preview when algorithms have executed */}
                {freshResultIds.length > 0 && (
                    <div className="mt-12 max-w-6xl mx-auto space-y-6">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <h3 className="text-xl font-bold">
                                Optimization Results ({freshResultIds.length} algorithm(s))
                            </h3>
                            <div className="flex flex-wrap gap-2">
                                {freshResultIds.map(id => (
                                    <button
                                        key={id}
                                        type="button"
                                        onClick={() => setActiveCalendarSource(id)}
                                        className={cn(
                                            'px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors',
                                            activeCalendarSource === id
                                                ? 'bg-indigo-600 text-white border-indigo-600'
                                                : 'bg-white/50 dark:bg-white/5 border-white/20 hover:bg-indigo-500/10'
                                        )}
                                    >
                                        View {ALGORITHM_METADATA[id].shortName}
                                    </button>
                                ))}
                                {freshResultIds.length > 1 && (
                                    <button
                                        type="button"
                                        onClick={() => navigate('/algorithms/compare')}
                                        className="px-3 py-1.5 rounded-lg text-xs font-bold bg-purple-600 text-white hover:bg-purple-500 transition-colors"
                                    >
                                        Open Full Comparison View
                                    </button>
                                )}
                            </div>
                        </div>

                        {activeAlgoResult ? (
                            <ResultSummaryPanel
                                result={activeAlgoResult}
                                isStale={isResultStale(activeAlgoResult.algorithmId)}
                                onReRun={() =>
                                    void runSingleAlgorithm(activeAlgoResult.algorithmId)
                                }
                            />
                        ) : (
                            results[freshResultIds[0]] && (
                                <ResultSummaryPanel
                                    result={results[freshResultIds[0]]!}
                                    isStale={isResultStale(freshResultIds[0])}
                                    onReRun={() => void runSingleAlgorithm(freshResultIds[0])}
                                />
                            )
                        )}
                    </div>
                )}
            </div>
        </section>
    );
}
