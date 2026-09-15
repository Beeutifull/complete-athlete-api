import { describe, expect, it } from 'vitest';
import {
  type BodyEntry,
  bodySummary,
  relativeStrength,
  waistTrend,
  weightAverage,
  weightDirection,
  weightTrend,
} from './body.js';

/** Niz dnevnih merenja koji počinje na `from` i ide unazad `days` dana. */
function days(from: string, values: readonly number[]): BodyEntry[] {
  const start = Date.parse(`${from}T00:00:00Z`);
  return values.map((weightKg, i) => ({
    date: new Date(start - i * 86_400_000).toISOString().slice(0, 10),
    weightKg,
  }));
}

describe('sedmodnevni prosek mase (dokument 14 §2.2)', () => {
  it('traži bar četiri merenja u prozoru', () => {
    expect(weightAverage(days('2026-10-17', [100, 100.5, 99.8]), '2026-10-17')).toEqual({
      average: null,
      entries: 3,
    });
    expect(
      weightAverage(days('2026-10-17', [100, 100.5, 99.8, 100.1]), '2026-10-17'),
    ).toMatchObject({
      average: 100.1,
      entries: 4,
    });
  });

  it('propušten dan se ne popunjava, prosek radi sa onim što postoji', () => {
    const entries: BodyEntry[] = [
      { date: '2026-10-17', weightKg: 100 },
      { date: '2026-10-16', weightKg: 100 },
      { date: '2026-10-14', weightKg: 101 },
      { date: '2026-10-12', weightKg: 101 },
    ];
    expect(weightAverage(entries, '2026-10-17')).toMatchObject({ average: 100.5, entries: 4 });
  });

  it('merenja izvan prozora ne ulaze', () => {
    const entries = [
      ...days('2026-10-17', [100, 100, 100, 100]),
      { date: '2026-10-01', weightKg: 110 },
    ];
    expect(weightAverage(entries, '2026-10-17').average).toBe(100);
  });
});

describe('smer trenda je opis, ne ocena (dokument 14 §2.3)', () => {
  it('ispod pola kilograma je stabilno, do 1,5 blago, iznad izraženo', () => {
    expect(weightDirection(0.4)).toBe('STABLE');
    expect(weightDirection(-0.4)).toBe('STABLE');
    expect(weightDirection(1.2)).toBe('UP_SLIGHT');
    expect(weightDirection(-1.2)).toBe('DOWN_SLIGHT');
    expect(weightDirection(2)).toBe('UP_CLEAR');
    expect(weightDirection(-2)).toBe('DOWN_CLEAR');
  });

  it('trend se računa iz proseka, ne iz pojedinačnih dana', () => {
    const entries = [
      ...days('2026-10-17', [99, 99.2, 99.1, 99.3]),
      ...days('2026-10-03', [100.5, 100.6, 100.4, 100.5]),
    ];
    const trend = weightTrend(entries, '2026-10-17');
    expect(trend.average).toBe(99.2);
    expect(trend.delta14).toBe(-1.3);
    expect(trend.direction14).toBe('DOWN_SLIGHT');
    // za 28 dana nema drugog proseka, pa nema ni trenda
    expect(trend.delta28).toBeNull();
    expect(trend.direction28).toBeNull();
  });

  it('bez validnog proseka nema nijednog trenda', () => {
    const trend = weightTrend(days('2026-10-17', [100, 100]), '2026-10-17');
    expect(trend.average).toBeNull();
    expect(trend.delta14).toBeNull();
  });
});

describe('struk na četiri nedelje (dokument 14 §3.2)', () => {
  const waist = (date: string, waistCm: number): BodyEntry => ({ date, waistCm });

  it('jedno merenje daje broj i dan, ali ne i trend', () => {
    const trend = waistTrend([waist('2026-10-17', 96)], '2026-10-17');
    expect(trend.latest).toEqual({ cm: 96, on: '2026-10-17' });
    expect(trend.delta4w).toBeNull();
    expect(trend.direction).toBeNull();
  });

  it('promena od jednog centimetra je unutar šuma i ostaje stabilno', () => {
    const trend = waistTrend([waist('2026-09-26', 96), waist('2026-10-17', 95)], '2026-10-17');
    expect(trend.delta4w).toBe(-1);
    expect(trend.direction).toBe('STABLE');
  });

  it('1,9 cm je i dalje ispod praga, 2 cm nije', () => {
    const under = waistTrend([waist('2026-09-26', 96), waist('2026-10-17', 94.1)], '2026-10-17');
    expect(under.direction).toBe('STABLE');
    const over = waistTrend([waist('2026-09-26', 96), waist('2026-10-17', 94)], '2026-10-17');
    expect(over.direction).toBe('DOWN');
  });

  it('dva merenja dan za danom nisu četvoronedeljni trend', () => {
    const trend = waistTrend([waist('2026-10-16', 96), waist('2026-10-17', 94)], '2026-10-17');
    expect(trend.spanDays).toBe(1);
    expect(trend.delta4w).toBeNull();
    expect(trend.direction).toBeNull();
  });

  it('manja promena održana dve uzastopne nedelje je smer', () => {
    const trend = waistTrend(
      [waist('2026-10-03', 96), waist('2026-10-10', 95.5), waist('2026-10-17', 95)],
      '2026-10-17',
    );
    expect(trend.delta4w).toBe(-1);
    expect(trend.spanDays).toBe(14);
    expect(trend.direction).toBe('DOWN');
  });

  it('tri merenja u tri dana nisu tri nedelje', () => {
    const trend = waistTrend(
      [
        waist('2026-09-26', 96),
        waist('2026-10-15', 95.9),
        waist('2026-10-16', 95.5),
        waist('2026-10-17', 95),
      ],
      '2026-10-17',
    );
    // ukupno −1 cm, ali međukoraci su iz istog jutra: to nije „održano dve nedelje"
    expect(trend.direction).toBe('STABLE');
  });

  it('merenje starije od prozora se ne prikazuje kao trenutno', () => {
    const trend = waistTrend([waist('2025-10-17', 110), waist('2026-10-17', 95)], '2026-10-17');
    expect(trend.latest).toEqual({ cm: 95, on: '2026-10-17' });
    expect(trend.delta4w).toBeNull();
  });
});

describe('opis dva trenda jedan pored drugog (dokument 14 §3.2, §9)', () => {
  it('bez dovoljno merenja kaže koliko nedostaje, bez opomene', () => {
    const summary = bodySummary(days('2026-10-17', [100, 100]), '2026-10-17');
    expect(summary.note).toContain('Nedovoljno merenja');
    expect(summary.note).toContain('2');
  });

  it('masa stabilna uz struk u padu se opisuje, bez zaključka o kompoziciji', () => {
    const entries: BodyEntry[] = [
      ...days('2026-10-17', [100, 100.1, 99.9, 100]),
      ...days('2026-09-19', [100, 100, 100.2, 99.8]),
      { date: '2026-09-26', waistCm: 96 },
      { date: '2026-10-17', waistCm: 94 },
    ];
    const summary = bodySummary(entries, '2026-10-17');
    expect(summary.note).toContain('Masa stabilna');
    expect(summary.note).toContain('struk u padu');
    // dokument 14 §9: nikad reč "mast", nikad zaključak o kompoziciji
    expect(summary.note.toLowerCase()).not.toContain('mast');
    expect(summary.note.toLowerCase()).not.toContain('rekompozicij');
  });
});

describe('relativna snaga (dokument 14 §7)', () => {
  it('prosek ne gubi stotinke koje baza čuva', () => {
    const entries = days('2026-10-17', [100.05, 100.05, 100.04, 100.04]);
    expect(weightAverage(entries, '2026-10-17').average).toBe(100);
  });

  it('isti dan upisan dvaput ulazi u prosek jednom', () => {
    const entries = [
      { date: '2026-10-17', weightKg: 90 },
      { date: '2026-10-17', weightKg: 100 },
      { date: '2026-10-16', weightKg: 100 },
      { date: '2026-10-15', weightKg: 100 },
      { date: '2026-10-14', weightKg: 100 },
    ];
    expect(weightAverage(entries, '2026-10-17')).toMatchObject({ average: 100, entries: 4 });
  });

  it('deli e1RM prosekom mase', () => {
    expect(relativeStrength(103, 100.4)).toBe(1.03);
  });

  it('bez proseka se ne prikazuje, jer bi deljenje pretpostavkom dalo pretpostavku', () => {
    expect(relativeStrength(103, null)).toBeNull();
    expect(relativeStrength(103, 0)).toBeNull();
  });
});
