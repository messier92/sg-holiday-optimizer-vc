import type { PublicHoliday } from '../types/index.ts';

export interface HolidayCSVParseResult {
    holidays: PublicHoliday[];
    errors: string[];
    warnings: string[];
    detectedYear?: number;
}

/**
 * Parses a single RFC-4180 CSV line into fields, supporting quoted fields,
 * commas inside quotes, and doubled-quote escapes ("").
 */
function parseCSVLine(line: string): string[] {
    const fields: string[] = [];
    let current = '';
    let inQuotes = false;

    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQuotes) {
            if (ch === '"') {
                if (i + 1 < line.length && line[i + 1] === '"') {
                    current += '"';
                    i++;
                } else {
                    inQuotes = false;
                }
            } else {
                current += ch;
            }
        } else if (ch === '"') {
            inQuotes = true;
        } else if (ch === ',') {
            fields.push(current.trim());
            current = '';
        } else {
            current += ch;
        }
    }

    if (inQuotes) {
        throw new Error('Unclosed double quote in CSV row.');
    }

    fields.push(current.trim());
    return fields;
}

const DD_MM_YYYY_REGEX = /^(\d{2})-(\d{2})-(\d{4})$/;

/**
 * Validates and converts a strict DD-MM-YYYY date string to ISO YYYY-MM-DD.
 * Returns null if the format or calendar date is invalid (e.g. 32-01-2027 or 29-02-2027).
 */
export function parseDDMMYYYYToISO(rawDate: string): string | null {
    const match = DD_MM_YYYY_REGEX.exec(rawDate.trim());
    if (!match) return null;

    const day = Number(match[1]);
    const month = Number(match[2]);
    const year = Number(match[3]);

    if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
        return null;
    }

    const d = new Date(Date.UTC(year, month - 1, day));
    if (
        d.getUTCFullYear() !== year ||
        d.getUTCMonth() !== month - 1 ||
        d.getUTCDate() !== day
    ) {
        return null;
    }

    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Converts an ISO YYYY-MM-DD date string to DD-MM-YYYY.
 */
export function formatISOToDDMMYYYY(isoDate: string): string {
    const parts = isoDate.split('-');
    if (parts.length !== 3) return isoDate;
    return `${parts[2]}-${parts[1]}-${parts[0]}`;
}

/**
 * Parses a public holidays CSV file in the format ["Holiday","Date"],
 * where "Date" is in DD-MM-YYYY format. Zero external dependencies.
 */
export function parseHolidayCSV(csvText: string): HolidayCSVParseResult {
    const errors: string[] = [];
    const warnings: string[] = [];
    const holidays: PublicHoliday[] = [];
    const seenDates = new Set<string>();
    const yearCounts = new Map<number, number>();

    const cleaned = csvText.replace(/^\uFEFF/, '');
    const rawLines = cleaned.split(/\r\n|\n|\r/);

    let headerChecked = false;

    for (let i = 0; i < rawLines.length; i++) {
        const lineNumber = i + 1;
        const line = rawLines[i];
        if (!line.trim()) continue;

        let fields: string[];
        try {
            fields = parseCSVLine(line);
        } catch (err) {
            errors.push(
                `Row ${lineNumber}: ${err instanceof Error ? err.message : 'Invalid CSV syntax.'}`
            );
            continue;
        }

        // Handle optional header row on the first non-empty line
        if (!headerChecked) {
            headerChecked = true;
            const c0 = (fields[0] ?? '').toLowerCase();
            const c1 = (fields[1] ?? '').toLowerCase();
            if (c0 === 'holiday' && c1 === 'date') {
                continue;
            }
            if (c0 === 'date' && c1 === 'holiday') {
                errors.push(
                    `Row ${lineNumber}: Expected column order ["Holiday","Date"], but found ["${fields[0]}","${fields[1]}"].`
                );
                return { holidays: [], errors, warnings };
            }
        }

        if (fields.length < 2) {
            errors.push(
                `Row ${lineNumber}: Expected 2 columns ("Holiday","Date"), found ${fields.length}.`
            );
            continue;
        }

        if (fields.length > 2 && fields.slice(2).some(f => f.length > 0)) {
            errors.push(
                `Row ${lineNumber}: Expected exactly 2 columns ("Holiday","Date"). Wrap holiday names containing commas in double quotes.`
            );
            continue;
        }

        const holidayName = fields[0].trim();
        const rawDate = fields[1].trim();

        if (!holidayName) {
            errors.push(`Row ${lineNumber}: Holiday name cannot be empty.`);
            continue;
        }

        const isoDate = parseDDMMYYYYToISO(rawDate);
        if (!isoDate) {
            errors.push(
                `Row ${lineNumber}: Invalid date "${rawDate}". Expected a real calendar date in DD-MM-YYYY format.`
            );
            continue;
        }

        if (seenDates.has(isoDate)) {
            warnings.push(
                `Row ${lineNumber}: Duplicate date ${rawDate} ("${holidayName}") skipped.`
            );
            continue;
        }

        seenDates.add(isoDate);
        holidays.push({ date: isoDate, name: holidayName });

        const yr = Number(isoDate.slice(0, 4));
        yearCounts.set(yr, (yearCounts.get(yr) ?? 0) + 1);
    }

    holidays.sort((a, b) => a.date.localeCompare(b.date));

    let detectedYear: number | undefined;
    let bestCount = -1;
    for (const [yr, count] of yearCounts.entries()) {
        if (count > bestCount || (count === bestCount && detectedYear !== undefined && yr < detectedYear)) {
            bestCount = count;
            detectedYear = yr;
        }
    }

    if (errors.length === 0 && holidays.length === 0) {
        errors.push('No valid holiday rows found in CSV. Expected format: ["Holiday","Date"] with DD-MM-YYYY dates.');
    }

    return {
        holidays,
        errors,
        warnings,
        detectedYear
    };
}

/**
 * Generates a downloadable sample CSV string in the exact ["Holiday","Date"] (DD-MM-YYYY) format.
 */
export function generateSampleHolidayCSV(holidays: PublicHoliday[]): string {
    const lines = ['"Holiday","Date"'];
    for (const h of holidays) {
        const escapedName = h.name.replace(/"/g, '""');
        lines.push(`"${escapedName}","${formatISOToDDMMYYYY(h.date)}"`);
    }
    return lines.join('\n') + '\n';
}
