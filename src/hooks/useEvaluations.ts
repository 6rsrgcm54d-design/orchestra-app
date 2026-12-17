import { useState, useCallback } from 'react';
import toast from 'react-hot-toast';
import { readRange, appendRows, updateRange, ensureSheetExists, isAppsScript, isLocalId, INITIAL_LOCAL_DATA } from '../api/sheetsApi';
import { useSheets } from '../context/SheetsContext';
import type { Evaluation, Criteria, Student, SheetsMeta, SheetItem, Periodo } from '../types';
import { safeStorage } from '../utils/storage';
import {
  getStoredLevelTemplates,
  saveStoredLevelTemplates,
  DEFAULT_LEVEL_TEMPLATES,
} from '../utils/nameParser';
import { normalizeOrchestraName, isSameOrchestra } from '../utils/orchestras';

const DEFAULT_CB_TAB = 'Avaliações CB';
const DEFAULT_SEC_TAB = 'Avaliações Secundário';
const CRIT_TAB = 'Critérios';

export function getCriteriaTabName(sheetsMeta?: SheetsMeta | null): string {
  if (!sheetsMeta?.sheets?.length) return CRIT_TAB;
  const found = sheetsMeta.sheets.find((s) => {
    const norm = s.properties.title.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return norm.includes('criter');
  });
  return found ? found.properties.title : CRIT_TAB;
}

export const USER_EVAL_HEADER_CB = [
  'Ordem',
  'Nome Aluno',
  'Grau',
  'Naipe',
  'Orquestra',
  'Nível',
  'Observações',
];

export const USER_EVAL_HEADER_SEC = [
  'Ordem',
  'Nome Aluno',
  'Grau',
  'Naipe',
  'Orquestra',
  'Classificação Final',
];

export const USER_EVAL_HEADER = USER_EVAL_HEADER_CB;

export function cleanStudentName(name?: string): string {
  if (!name) return '';
  return name
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

export function colIndexToA1(colIdx: number): string {
  let letter = '';
  let temp = colIdx;
  while (temp >= 0) {
    letter = String.fromCharCode((temp % 26) + 65) + letter;
    temp = Math.floor(temp / 26) - 1;
  }
  return letter;
}

export function normalizeOrchestra(orch?: string): string {
  return normalizeOrchestraName(orch);
}

export function getGrauNumber(grau?: string): number | null {
  if (!grau) return null;
  const match = String(grau).match(/(\d+)/);
  return match ? parseInt(match[1], 10) : null;
}

export function isCbOrchestra(orquestra?: string): boolean {
  if (!orquestra) return true;
  const lower = orquestra.toLowerCase().trim();
  if (lower.includes('acad') || lower.includes('juv')) return true;
  if (lower.includes('artave') || lower.includes('10')) return false;
  return true;
}

export function uses20Scale(studentOrch?: string, studentGrau?: string): boolean {
  if (!studentOrch) return false;
  const lower = studentOrch.toLowerCase().trim();
  // Artave e Orquestra 10º ano usam sempre a escala de 0 a 20
  if (lower.includes('artave') || lower.includes('10')) return true;
  // Alunos da Orquestra Académica do 6º ao 8º grau (ou superior) usam 0 a 20
  if (lower.includes('acad')) {
    const grauNum = getGrauNumber(studentGrau);
    if (grauNum !== null && grauNum >= 6) return true;
  }
  return false;
}

export function extractPeriodFromTabTitle(title: string): Periodo | null {
  const norm = title.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (/(?:^|[\s\-_(])2\s*[º°]?\s*(?:p(?:eriodo)?\b)/i.test(norm) || /(?:^|[\s\-_(])2[º°](?:$|[\s\-_)])/i.test(norm)) return 2;
  if (/(?:^|[\s\-_(])3\s*[º°]?\s*(?:p(?:eriodo)?\b)/i.test(norm) || /(?:^|[\s\-_(])3[º°](?:$|[\s\-_)])/i.test(norm)) return 3;
  if (/(?:^|[\s\-_(])1\s*[º°]?\s*(?:p(?:eriodo)?\b)/i.test(norm) || /(?:^|[\s\-_(])1[º°](?:$|[\s\-_)])/i.test(norm)) return 1;
  return null;
}

export function getDefaultEvalTabNames(periodo: Periodo = 1): EvalTabsInfo {
  if (periodo === 2) {
    return {
      cbTab: 'Avaliações CB 2º Período',
      secundarioTab: 'Avaliações Secundário 2º Período',
    };
  }
  if (periodo === 3) {
    return {
      cbTab: 'Avaliações CB 3º Período',
      secundarioTab: 'Avaliações Secundário 3º Período',
    };
  }
  return { cbTab: DEFAULT_CB_TAB, secundarioTab: DEFAULT_SEC_TAB };
}

export interface EvalTabsInfo {
  cbTab: string;
  secundarioTab: string;
}

export function getEvalTabs(sheetsMeta?: SheetsMeta | null, periodo: Periodo = 1): EvalTabsInfo {
  const defaults = getDefaultEvalTabNames(periodo);
  if (!sheetsMeta?.sheets?.length) {
    return defaults;
  }

  const allTitles = sheetsMeta.sheets.map((s: SheetItem) => s.properties.title);
  const titles = allTitles.filter((t) => {
    const p = extractPeriodFromTabTitle(t);
    if (periodo === 1) return p === null || p === 1;
    return p === periodo;
  });

  // 1. Procurar aba CB (Básico)
  const cbTab =
    titles.find((t) => {
      const norm = t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      return (
        (norm.includes('avaliac') || norm.includes('classifica')) &&
        (norm.includes('cb') || norm.includes('basico') || norm.includes('juvenil') || norm.includes('academica'))
      );
    }) ||
    titles.find((t) => {
      const norm = t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      return norm === 'cb' || norm === 'basico' || norm.includes('avaliacoes cb') || norm.includes('avaliacoe cb');
    }) ||
    (periodo === 1
      ? titles.find((t) => {
          const norm = t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
          return norm === 'avaliacoes' || norm === 'avaliacao';
        })
      : undefined) ||
    defaults.cbTab;

  // 2. Procurar aba Secundário / CP / 0-20
  let secTab = titles.find((t) => {
    if (t === cbTab) return false;
    const norm = t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const isEval = norm.includes('avaliac') || norm.includes('classifica');
    const isSec =
      norm.includes('secund') ||
      norm.includes('cp') ||
      norm.includes('prof') ||
      norm.includes('20') ||
      (norm.includes('10') && !norm.includes('alun'));
    return isEval && isSec;
  });

  if (!secTab) {
    // Procura tab com nome de secundário/profissional mesmo sem palavra "avaliações"
    secTab = titles.find((t) => {
      if (t === cbTab) return false;
      const norm = t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      if (/aluno|lista|repert|ensaio|concerto|plano|chef|geral|criterio|prova/i.test(norm)) return false;
      return (
        norm.includes('secund') ||
        norm.includes('cp') ||
        norm.includes('prof') ||
        norm.includes('20')
      );
    });
  }

  if (!secTab) {
    // Procura outra aba de avaliação diferente de cbTab
    secTab = titles.find((t) => {
      if (t === cbTab) return false;
      const norm = t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      return norm.includes('avaliac') || norm.includes('classifica');
    });
  }

  if (!secTab) {
    secTab = defaults.secundarioTab;
  }

  return { cbTab, secundarioTab: secTab };
}

export function getEvalTabName(sheetsMeta?: SheetsMeta | null, periodo: Periodo = 1): string {
  return getEvalTabs(sheetsMeta, periodo).cbTab;
}

export function getTargetEvalTab(
  orquestra: string | undefined,
  sheetsMeta?: SheetsMeta | null,
  periodo: Periodo = 1
): string {
  const tabs = getEvalTabs(sheetsMeta, periodo);
  return isCbOrchestra(orquestra) ? tabs.cbTab : tabs.secundarioTab;
}

export function formatSheetRange(tab: string, range: string): string {
  const clean = tab.replace(/^'+|'+$/g, '').trim();
  return `'${clean}'!${range}`;
}

interface HeaderMapping {
  colOrdem: number;
  colNome: number;
  colGrau: number;
  colNaipe: number;
  colOrquestra: number;
  colClassificacao: number;
  colObservacoes: number;
  colCriterio: number;
  colData: number;
  rawHeader: string[];
}

function parseHeader(headerRow: string[]): HeaderMapping {
  const norm = headerRow.map((c) =>
    (c || '')
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
  );
  const findCol = (predicate: (col: string) => boolean) => norm.findIndex(predicate);

  const colOrdem = findCol((c) => c.includes('ordem') || c === '#' || c === 'nº' || c === 'numero' || c === 'no');
  const colNome = findCol((c) => c.includes('nome') || c.includes('aluno'));
  const colGrau = findCol((c) => c.includes('grau') || c.includes('ano'));
  const colNaipe = findCol((c) => c.includes('naipe') || c.includes('instrumento'));
  const colOrquestra = findCol((c) => c.includes('orquestra'));
  const colClassificacao = findCol(
    (c) =>
      c.includes('classifica') ||
      c.includes('nivel') ||
      c.includes('pontua') ||
      c.includes('nota') ||
      c.includes('final') ||
      c.includes('20')
  );
  const colObservacoes = findCol((c) => c.includes('observa') || c.includes('notas'));
  const colCriterio = findCol((c) => c.includes('criter'));
  const colData = findCol((c) => c.includes('data'));

  return {
    colOrdem,
    colNome,
    colGrau,
    colNaipe,
    colOrquestra,
    colClassificacao,
    colObservacoes,
    colCriterio,
    colData,
    rawHeader: headerRow,
  };
}

function deduceScore(obs: string): number {
  if (!obs) return 0;
  const lower = obs.toLowerCase();
  if (lower.includes('excelente') || /^[5]\b/.test(obs.trim())) return 5;
  if (lower.includes('muito bom') || /\bbom\b/.test(lower) || /^[4]\b/.test(obs.trim())) return 4;
  if (lower.includes('satisfat') || /^[3]\b/.test(obs.trim())) return 3;
  if (lower.includes('insuficiente') || lower.includes('dificuldade') || /^[2]\b/.test(obs.trim())) return 2;
  if (lower.includes('muito fraco') || lower.includes('não atingiu') || lower.includes('nao atingiu') || /^[1]\b/.test(obs.trim())) return 1;
  return 0;
}

function rowToEvaluation(row: string[], rowIndex: number, mapping: HeaderMapping, periodo: Periodo = 1): Evaluation {
  const nomeAluno = mapping.colNome !== -1 ? (row[mapping.colNome] ?? '').trim() : '';
  const ordem = mapping.colOrdem !== -1 ? (row[mapping.colOrdem] ?? '').trim() : '';
  const grau = mapping.colGrau !== -1 ? (row[mapping.colGrau] ?? '').trim() : '';
  const naipe = mapping.colNaipe !== -1 ? (row[mapping.colNaipe] ?? '').trim() : '';
  const rawOrquestra = mapping.colOrquestra !== -1 ? (row[mapping.colOrquestra] ?? '').trim() : '';
  const orquestra = normalizeOrchestraName(rawOrquestra);
  const observacoes = mapping.colObservacoes !== -1 ? (row[mapping.colObservacoes] ?? '').trim() : '';
  const criterio = mapping.colCriterio !== -1 ? (row[mapping.colCriterio] ?? '').trim() : '';
  const data = mapping.colData !== -1 ? (row[mapping.colData] ?? '').trim() : '';

  let pontuacao = 0;
  let classificacao20: number | null = null;
  if (mapping.colClassificacao !== -1 && row[mapping.colClassificacao] !== undefined && String(row[mapping.colClassificacao]).trim() !== '') {
    const rawVal = String(row[mapping.colClassificacao]).trim().replace(',', '.');
    const parsed = parseFloat(rawVal);
    if (!isNaN(parsed)) {
      pontuacao = parsed;
      classificacao20 = parsed;
    }
  }
  if (mapping.colClassificacao === -1 && !pontuacao && observacoes) {
    pontuacao = deduceScore(observacoes);
  }

  return {
    id: `eval-p${periodo}-${rowIndex}-${nomeAluno.toLowerCase().replace(/\s+/g, '-') || rowIndex}`,
    rowIndex,
    periodo,
    ordem,
    nomeAluno,
    grau,
    naipe,
    orquestra,
    criterio,
    pontuacao,
    classificacao20,
    data: data || new Date().toISOString().split('T')[0],
    observacoes,
  };
}

function rowToCriteria(row: string[], rowIndex: number): Criteria {
  return {
    id: `crit-${rowIndex}`,
    rowIndex,
    nome: row[0] ?? '',
    descricao: row[1] ?? '',
    peso: parseFloat(row[2] ?? '1'),
  };
}

const CACHE_EVALS_KEY = 'orchestra_cache_evaluations';
const CACHE_CRIT_KEY = 'orchestra_cache_criteria';

function getInitialEvaluations(): Evaluation[] {
  const saved = safeStorage.getItem(CACHE_EVALS_KEY);
  if (saved !== null) {
    try {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) {
        return parsed.map((ev: Evaluation) => ({ ...ev, periodo: ev.periodo || 1 }));
      }
    } catch {}
  }
  return [];
}

function getInitialCriteria(): Criteria[] {
  const saved = safeStorage.getItem(CACHE_CRIT_KEY);
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch {}
  }
  const raw = INITIAL_LOCAL_DATA['Critérios'] || [];
  if (raw.length > 1) {
    const list = raw.slice(1).map((row, i) => rowToCriteria(row, i + 2));
    safeStorage.setItem(CACHE_CRIT_KEY, JSON.stringify(list));
    return list;
  }
  return [];
}

export function useEvaluations() {
  const { config, sheetsMeta, refreshMeta } = useSheets();
  const [evaluations, setEvaluations] = useState<Evaluation[]>(getInitialEvaluations);
  const [criteria, setCriteria] = useState<Criteria[]>(getInitialCriteria);
  const [levelTemplates, setLevelTemplates] = useState<Record<number, string>>(getStoredLevelTemplates);
  const [detectedHeader, setDetectedHeader] = useState<string[]>(USER_EVAL_HEADER_CB);
  const [isLoading, setIsLoading] = useState(false);

  const evalTabs = getEvalTabs(sheetsMeta);

  // Garante que as abas de avaliação (para um período ou todos os 3 períodos) existem no Google Sheets
  const ensureTabsExist = useCallback(
    async (periodo?: Periodo): Promise<EvalTabsInfo> => {
      const targetPeriodo = periodo || 1;
      const targetTabs = getEvalTabs(sheetsMeta, targetPeriodo);
      if (!config || isLocalId(config.spreadsheetId)) {
        return targetTabs;
      }
      const periodosToCheck: Periodo[] = periodo ? [periodo] : [1, 2, 3];
      const existingTitles = (sheetsMeta?.sheets || []).map((s) => s.properties.title.trim().toLowerCase());
      let created = false;
      for (const p of periodosToCheck) {
        const t = getEvalTabs(sheetsMeta, p);
        if (!existingTitles.includes(t.cbTab.trim().toLowerCase())) {
          try {
            await ensureSheetExists(config.spreadsheetId, sheetsMeta?.sheets, t.cbTab, USER_EVAL_HEADER_CB);
            created = true;
          } catch {}
        }
        if (!existingTitles.includes(t.secundarioTab.trim().toLowerCase())) {
          try {
            await ensureSheetExists(config.spreadsheetId, sheetsMeta?.sheets, t.secundarioTab, USER_EVAL_HEADER_SEC);
            created = true;
          } catch {}
        }
      }
      if (created) {
        await refreshMeta();
      }
      return targetTabs;
    },
    [config, sheetsMeta, refreshMeta]
  );

  const ensureTabExists = useCallback(
    async (periodo: Periodo = 1): Promise<string> => {
      const tabs = await ensureTabsExist(periodo);
      return tabs.cbTab;
    },
    [ensureTabsExist]
  );

  // Guarda novos modelos de observação (1 a 5)
  // Guarda novos modelos de observação (1 a 5) no Google Sheets (aba Critérios)
  const saveLevelTemplates = useCallback(
    async (newTemplates: Record<number, string>) => {
      setLevelTemplates(newTemplates);
      saveStoredLevelTemplates(newTemplates);

      if (!config) {
        toast.success('Textos dos níveis guardados com sucesso!');
        return;
      }

      const critTab = getCriteriaTabName(sheetsMeta);
      try {
        let existingRows: string[][] = [];
        try {
          existingRows = await readRange(config.spreadsheetId, formatSheetRange(critTab, 'A:B'));
        } catch {}

        let critRows: string[][];
        if (existingRows && existingRows.length > 1) {
          const updated = [...existingRows];
          if (!updated[0] || updated[0].length === 0) {
            updated[0] = ['Nível', 'Observação Padrão'];
          }
          const handled = new Set<number>();
          for (let i = 1; i < updated.length; i++) {
            const lvl = parseInt(String(updated[i][0] || '').replace(/\D/g, ''), 10);
            if (lvl >= 1 && lvl <= 5) {
              updated[i][1] = newTemplates[lvl] || '';
              handled.add(lvl);
            }
          }
          [5, 4, 3, 2, 1].forEach((lvl) => {
            if (!handled.has(lvl)) {
              updated.push([String(lvl), newTemplates[lvl] || '']);
            }
          });
          critRows = updated;
        } else {
          critRows = [
            ['Nível', 'Observação Padrão'],
            ['5', newTemplates[5] || DEFAULT_LEVEL_TEMPLATES[5]],
            ['4', newTemplates[4] || DEFAULT_LEVEL_TEMPLATES[4]],
            ['3', newTemplates[3] || DEFAULT_LEVEL_TEMPLATES[3]],
            ['2', newTemplates[2] || DEFAULT_LEVEL_TEMPLATES[2]],
            ['1', newTemplates[1] || DEFAULT_LEVEL_TEMPLATES[1]],
          ];
        }

        await updateRange(
          config.spreadsheetId,
          formatSheetRange(critTab, `A1:B${critRows.length}`),
          critRows
        );
        toast.success('Textos guardados na aba Critérios do Google Sheets!');
      } catch (err) {
        console.error('Erro ao guardar critérios no Sheets:', err);
        toast.success('Textos guardados localmente.');
      }
    },
    [config, sheetsMeta]
  );

  const loadCriteria = useCallback(async () => {
    if (!config) return;
    try {
      const critTab = getCriteriaTabName(sheetsMeta);
      const rows = await readRange(config.spreadsheetId, formatSheetRange(critTab, 'A:C'));
      if (rows && rows.length > 1) {
        const loadedTpls: Record<number, string> = { ...levelTemplates };
        let hasLevelTpls = false;
        rows.slice(1).forEach((r) => {
          const firstVal = (r[0] || '').trim();
          const lvlNum = parseInt(firstVal.replace(/\D/g, ''), 10);
          const tplText = (r[1] || '').trim();
          if (lvlNum >= 1 && lvlNum <= 5 && tplText) {
            loadedTpls[lvlNum] = tplText;
            hasLevelTpls = true;
          }
        });

        if (hasLevelTpls) {
          setLevelTemplates(loadedTpls);
          saveStoredLevelTemplates(loadedTpls);
        }

        const loadedCrit = rows.slice(1).map((row, i) => rowToCriteria(row, i + 2));
        setCriteria(loadedCrit);
        safeStorage.setItem(CACHE_CRIT_KEY, JSON.stringify(loadedCrit));
      }
    } catch {
      // Ignora erro se aba não existir
    }
  }, [config, sheetsMeta, levelTemplates]);

  const load = useCallback(async () => {
    if (!config) return;
    setIsLoading(true);
    try {
      const allLoaded: Evaluation[] = [];
      const metaTitles = (sheetsMeta?.sheets || []).map((s) => s.properties.title.trim().toLowerCase());
      const hasMetaList = metaTitles.length > 0;
      const isScript = isAppsScript(config.spreadsheetId);

      const periodos: Periodo[] = [1, 2, 3];
      for (const p of periodos) {
        const tabs = getEvalTabs(sheetsMeta, p);
        const cbExists = !hasMetaList || metaTitles.includes(tabs.cbTab.trim().toLowerCase());
        const secExists = !hasMetaList || metaTitles.includes(tabs.secundarioTab.trim().toLowerCase());

        // 1. Carrega Avaliações CB (Académica e Juvenil)
        if (p === 1 || !isScript || cbExists) {
          try {
            const rowsCb = await readRange(config.spreadsheetId, formatSheetRange(tabs.cbTab, 'A:G'));
            if (rowsCb && rowsCb.length > 0) {
              const mappingCb = parseHeader(rowsCb[0]);
              if (p === 1) setDetectedHeader(rowsCb[0]);
              rowsCb.slice(1).forEach((row, i) => {
                const ev = rowToEvaluation(row, i + 2, mappingCb, p);
                if (ev.pontuacao > 0 || (ev.observacoes && ev.observacoes.trim().length > 0)) {
                  allLoaded.push(ev);
                }
              });
            }
          } catch {
            // Se a aba CB do 1º período com esse nome não existir, tenta 'Avaliações' como fallback
            if (p === 1 && tabs.cbTab !== 'Avaliações') {
              try {
                const rowsFb = await readRange(config.spreadsheetId, formatSheetRange('Avaliações', 'A:G'));
                if (rowsFb && rowsFb.length > 0) {
                  const mappingFb = parseHeader(rowsFb[0]);
                  rowsFb.slice(1).forEach((row, i) => {
                    const ev = rowToEvaluation(row, i + 2, mappingFb, 1);
                    if (ev.pontuacao > 0 || (ev.observacoes && ev.observacoes.trim().length > 0)) {
                      allLoaded.push(ev);
                    }
                  });
                }
              } catch {}
            }
          }
        }

        // 2. Carrega Avaliações Secundário (Artave e 10º ano - 0 a 20 valores)
        if (p === 1 || !isScript || secExists) {
          try {
            const rowsSec = await readRange(config.spreadsheetId, formatSheetRange(tabs.secundarioTab, 'A:G'));
            if (rowsSec && rowsSec.length > 0) {
              const mappingSec = parseHeader(rowsSec[0]);
              rowsSec.slice(1).forEach((row, i) => {
                const ev = rowToEvaluation(row, i + 2, mappingSec, p);
                if (ev.pontuacao > 0 || (ev.observacoes && ev.observacoes.trim().length > 0)) {
                  allLoaded.push(ev);
                }
              });
            }
          } catch {
            // Ignora se aba secundário ainda não existir
          }
        }
      }

      // Deduplicação por período + aluno + orquestra
      const dedupMap = new Map<string, Evaluation>();
      allLoaded.forEach((ev) => {
        const normName = cleanStudentName(ev.nomeAluno);
        const normOrch = normalizeOrchestra(ev.orquestra).toLowerCase();
        const key = `${ev.periodo || 1}|${normName}|${normOrch}`;
        if (!dedupMap.has(key)) {
          dedupMap.set(key, ev);
        } else {
          const prev = dedupMap.get(key)!;
          if ((!prev.pontuacao && ev.pontuacao > 0) || (!prev.observacoes && ev.observacoes)) {
            dedupMap.set(key, ev);
          }
        }
      });
      const uniqueLoaded = Array.from(dedupMap.values());

      setEvaluations(uniqueLoaded);
      safeStorage.setItem(CACHE_EVALS_KEY, JSON.stringify(uniqueLoaded));
      await loadCriteria();
    } catch (err) {
      toast.error(`Erro ao carregar avaliações: ${err instanceof Error ? err.message : 'Erro'}`);
    } finally {
      setIsLoading(false);
    }
  }, [config, sheetsMeta, loadCriteria]);

  // Atualização local imediata
  const updateEvaluation = useCallback((updated: Evaluation) => {
    const targetPeriodo = updated.periodo || 1;
    setEvaluations((prev) => {
      const idx = prev.findIndex(
        (e) =>
          (e.periodo || 1) === targetPeriodo &&
          (e.id === updated.id ||
            (e.nomeAluno.toLowerCase().trim() === updated.nomeAluno.toLowerCase().trim() &&
              (!e.orquestra || !updated.orquestra || e.orquestra.trim().toLowerCase() === updated.orquestra.trim().toLowerCase())))
      );
      let next: Evaluation[];
      if (idx >= 0) {
        next = [...prev];
        next[idx] = { ...next[idx], ...updated, periodo: targetPeriodo };
      } else {
        next = [...prev, { ...updated, periodo: targetPeriodo }];
      }
      safeStorage.setItem(CACHE_EVALS_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  // Gravação EM TEMPO REAL de um aluno no Google Sheets (no período selecionado)
  const saveSingleEvaluation = useCallback(
    async (
      student: { numero?: string; nome: string; grau?: string; naipe?: string; orquestra?: string },
      levelOrScore: number,
      observacoes: string,
      rowIndex?: number,
      periodo: Periodo = 1
    ) => {
      const isCB = isCbOrchestra(student.orquestra);
      const is20 = uses20Scale(student.orquestra, student.grau);
      const tabName = getTargetEvalTab(student.orquestra, sheetsMeta, periodo);
      const isClearing = levelOrScore <= 0 && (!observacoes || observacoes.trim().length === 0);

      const targetNormName = cleanStudentName(student.nome);
      const targetNormOrch = normalizeOrchestra(student.orquestra).toLowerCase();

      // 1. Atualiza estado local imediatamente (UI super rápida)
      if (isClearing) {
        setEvaluations((prev) => {
          const next = prev.filter((e) => {
            if ((e.periodo || 1) !== periodo) return true;
            const eNormName = cleanStudentName(e.nomeAluno);
            const eNormOrch = normalizeOrchestra(e.orquestra).toLowerCase();
            if (eNormName === targetNormName) {
              if (!targetNormOrch || !eNormOrch || eNormOrch === targetNormOrch) {
                return false;
              }
            }
            return true;
          });
          safeStorage.setItem(CACHE_EVALS_KEY, JSON.stringify(next));
          return next;
        });
      } else {
        const updatedEval: Evaluation = {
          id: `eval-p${periodo}-${student.nome.toLowerCase().replace(/\s+/g, '-')}`,
          rowIndex: rowIndex || -1,
          periodo,
          ordem: student.numero || '',
          nomeAluno: student.nome,
          grau: student.grau || '',
          naipe: student.naipe || '',
          orquestra: normalizeOrchestra(student.orquestra),
          pontuacao: levelOrScore,
          classificacao20: is20 ? levelOrScore : undefined,
          data: new Date().toISOString().split('T')[0],
          observacoes,
        };
        updateEvaluation(updatedEval);
      }

      if (!config) return;

      // 2. Gravação / Limpeza cirúrgica no Google Sheets
      try {
        const tabs = await ensureTabsExist(periodo);
        // Lista de abas do período a verificar caso seja limpeza
        const clearingCandidates =
          periodo === 1
            ? [tabName, tabs.secundarioTab, tabs.cbTab, 'Avaliações', 'Avaliações CB', 'Avaliações Secundário']
            : [tabName, tabs.secundarioTab, tabs.cbTab];

        const tabsToProcess = isClearing
          ? Array.from(new Set(clearingCandidates)).filter(
              (t) => !sheetsMeta?.sheets?.length || sheetsMeta.sheets.some((s) => s.properties.title.toLowerCase() === t.toLowerCase())
            )
          : [tabName];

        for (const currentTab of tabsToProcess) {
          try {
            let rows: string[][] = [];
            try {
              rows = await readRange(config.spreadsheetId, formatSheetRange(currentTab, 'A:G'));
            } catch {
              rows = [];
            }

            if (isClearing && (!rows || rows.length <= 1)) continue;

            // Se a aba está completamente vazia e não estamos a limpar, escreve o cabeçalho primeiro
            if (!isClearing && (!rows || rows.length === 0)) {
              const header = isCB ? USER_EVAL_HEADER_CB : USER_EVAL_HEADER_SEC;
              const endCol = isCB ? 'G' : 'F';
              await updateRange(config.spreadsheetId, formatSheetRange(currentTab, `A1:${endCol}1`), [header]);
              rows = [header];
            }

            const mapping = parseHeader(rows[0] || (isCB ? USER_EVAL_HEADER_CB : USER_EVAL_HEADER_SEC));
            const nameColIdx = mapping.colNome !== -1 ? mapping.colNome : 1;
            const classColIdx = mapping.colClassificacao !== -1 ? mapping.colClassificacao : 5;
            const obsColIdx = mapping.colObservacoes !== -1 ? mapping.colObservacoes : 6;

            if (isClearing) {
              for (let i = 1; i < rows.length; i++) {
                const rName = cleanStudentName(rows[i][nameColIdx]);
                if (rName === targetNormName) {
                  if (mapping.colOrquestra !== -1 && targetNormOrch) {
                    const rOrch = normalizeOrchestra(rows[i][mapping.colOrquestra]).toLowerCase();
                    if (rOrch && rOrch !== targetNormOrch) {
                      continue;
                    }
                  }
                  const clearRowIndex = i + 1;
                  const existingRow = [...rows[i]];
                  while (existingRow.length <= Math.max(classColIdx, obsColIdx)) {
                    existingRow.push('');
                  }
                  existingRow[classColIdx] = '';
                  if (mapping.colObservacoes !== -1) {
                    existingRow[obsColIdx] = '';
                  } else if (existingRow.length > 6) {
                    existingRow[6] = '';
                  }
                  const endLetter = colIndexToA1(existingRow.length - 1);
                  await updateRange(
                    config.spreadsheetId,
                    formatSheetRange(currentTab, `A${clearRowIndex}:${endLetter}${clearRowIndex}`),
                    [existingRow]
                  );
                }
              }
            } else {
              let foundRowIndex = -1;
              if (currentTab === tabName && rowIndex && rowIndex > 1 && rowIndex <= rows.length) {
                const rName = cleanStudentName(rows[rowIndex - 1][nameColIdx]);
                if (rName === targetNormName) {
                  foundRowIndex = rowIndex;
                }
              }

              if (foundRowIndex === -1) {
                for (let i = 1; i < rows.length; i++) {
                  const rName = cleanStudentName(rows[i][nameColIdx]);
                  if (rName === targetNormName) {
                    if (mapping.colOrquestra !== -1 && targetNormOrch) {
                      const rOrch = normalizeOrchestra(rows[i][mapping.colOrquestra]).toLowerCase();
                      if (rOrch && rOrch !== targetNormOrch) {
                        continue;
                      }
                    }
                    foundRowIndex = i + 1; // 1-based
                    break;
                  }
                }
              }

              if (foundRowIndex > 1) {
                const existingRow = [...rows[foundRowIndex - 1]];
                while (existingRow.length <= Math.max(classColIdx, obsColIdx)) {
                  existingRow.push('');
                }

                const scoreStr = levelOrScore > 0 ? String(levelOrScore) : '';
                existingRow[classColIdx] = scoreStr;

                if (mapping.colObservacoes !== -1) {
                  existingRow[obsColIdx] = observacoes || '';
                } else if (isCB && currentTab === tabs.cbTab) {
                  existingRow[6] = observacoes || '';
                }

                const endLetter = colIndexToA1(existingRow.length - 1);
                await updateRange(
                  config.spreadsheetId,
                  formatSheetRange(currentTab, `A${foundRowIndex}:${endLetter}${foundRowIndex}`),
                  [existingRow]
                );
              } else if (currentTab === tabName) {
                // Se não existe na aba de destino e NÃO é limpeza, cria nova linha
                const scoreStr = levelOrScore > 0 ? String(levelOrScore) : '';
                const newRow = isCB
                  ? [student.numero || '', student.nome, student.grau || '', student.naipe || '', student.orquestra || '', scoreStr, observacoes || '']
                  : [student.numero || '', student.nome, student.grau || '', student.naipe || '', student.orquestra || '', scoreStr];
                const endCol = isCB ? 'G' : 'F';
                await appendRows(config.spreadsheetId, formatSheetRange(currentTab, `A:${endCol}`), [newRow]);
              }
            }
          } catch (tabErr) {
            if (!isClearing) throw tabErr;
          }
        }
      } catch (err) {
        console.error('Erro ao guardar/limpar avaliação no Sheets:', err);
        toast.error(`Erro ao atualizar no Google Sheets: ${err instanceof Error ? err.message : 'Erro'}`);
      }
    },
    [config, sheetsMeta, updateEvaluation, ensureTabsExist]
  );

  // Guarda todas as avaliações de um período no Google Sheets (sincronizando todos os alunos nas respetivas abas)
  const saveAllEvaluations = useCallback(
    async (evalsToSave: Evaluation[], allStudents?: Student[], periodo: Periodo = 1) => {
      const validEvals = evalsToSave
        .filter((ev) => (ev.pontuacao && ev.pontuacao > 0) || (ev.observacoes && ev.observacoes.trim().length > 0))
        .map((ev) => ({ ...ev, periodo }));

      setEvaluations((prev) => {
        const otherPeriods = prev.filter((e) => (e.periodo || 1) !== periodo);
        const merged = [...otherPeriods, ...validEvals];
        safeStorage.setItem(CACHE_EVALS_KEY, JSON.stringify(merged));
        return merged;
      });

      if (!config) {
        toast.success(`Avaliações do ${periodo}º Período guardadas localmente!`);
        return;
      }

      const toastId = toast.loading(`A guardar ${periodo}º Período no Google Sheets...`);
      try {
        const tabs = await ensureTabsExist(periodo);
        const evalMap = new Map<string, Evaluation>();
        validEvals.forEach((ev) => {
          const key = `${(ev.nomeAluno || '').trim().toLowerCase()}|${normalizeOrchestra(ev.orquestra).toLowerCase()}`;
          evalMap.set(key, ev);
          evalMap.set((ev.nomeAluno || '').trim().toLowerCase(), ev);
        });

        const studentsList = allStudents || [];
        const cbStudents = studentsList.filter((s) => isCbOrchestra(s.orquestra));
        const secStudents = studentsList.filter((s) => !isCbOrchestra(s.orquestra));

        // 1. Sincroniza aba CB do período (Académica e Juvenil)
        if (cbStudents.length > 0) {
          const rowsCb: string[][] = [USER_EVAL_HEADER_CB];
          cbStudents.forEach((s, idx) => {
            const key = `${(s.nome || '').trim().toLowerCase()}|${normalizeOrchestra(s.orquestra).toLowerCase()}`;
            const ev = evalMap.get(key) || evalMap.get((s.nome || '').trim().toLowerCase());
            rowsCb.push([
              s.numero || String(idx + 1),
              s.nome,
              s.grau || '',
              s.naipe || '',
              s.orquestra || '',
              ev && ev.pontuacao > 0 ? String(ev.pontuacao) : '',
              ev ? ev.observacoes || '' : '',
            ]);
          });
          await updateRange(config.spreadsheetId, formatSheetRange(tabs.cbTab, `A1:G${rowsCb.length}`), rowsCb);
        }

        // 2. Sincroniza aba Secundário do período (Artave e 10º ano)
        if (secStudents.length > 0) {
          const rowsSec: string[][] = [USER_EVAL_HEADER_SEC];
          secStudents.forEach((s, idx) => {
            const key = `${(s.nome || '').trim().toLowerCase()}|${normalizeOrchestra(s.orquestra).toLowerCase()}`;
            const ev = evalMap.get(key) || evalMap.get((s.nome || '').trim().toLowerCase());
            rowsSec.push([
              s.numero || String(idx + 1),
              s.nome,
              s.grau || '',
              s.naipe || '',
              s.orquestra || '',
              ev && ev.pontuacao > 0 ? String(ev.pontuacao) : '',
            ]);
          });
          await updateRange(config.spreadsheetId, formatSheetRange(tabs.secundarioTab, `A1:F${rowsSec.length}`), rowsSec);
        }

        toast.success(`Avaliações do ${periodo}º Período sincronizadas no Google Sheets!`, { id: toastId });
        await load();
      } catch (err) {
        toast.error(`Erro ao guardar: ${err instanceof Error ? err.message : 'Erro'}`, { id: toastId });
      }
    },
    [config, ensureTabsExist, load]
  );

  const addEvaluation = useCallback(
    async (ev: Omit<Evaluation, 'id' | 'rowIndex'>) => {
      const targetPeriodo = ev.periodo || 1;
      const newEval: Evaluation = {
        ...ev,
        periodo: targetPeriodo,
        id: `eval-p${targetPeriodo}-new-${Date.now()}`,
        rowIndex: evaluations.length + 2,
      };
      const periodEvals = evaluations.filter((e) => (e.periodo || 1) === targetPeriodo);
      await saveAllEvaluations([...periodEvals, newEval], undefined, targetPeriodo);
    },
    [evaluations, saveAllEvaluations]
  );

  const removeEvaluation = useCallback(
    async (ev: Evaluation) => {
      await saveSingleEvaluation(
        {
          nome: ev.nomeAluno,
          orquestra: ev.orquestra,
          grau: ev.grau,
          naipe: ev.naipe,
          numero: ev.ordem,
        },
        0,
        '',
        ev.rowIndex,
        ev.periodo || 1
      );
      toast.success(`Classificação de ${ev.nomeAluno} limpa no Google Sheets.`);
    },
    [saveSingleEvaluation]
  );

  const ensureHeaders = useCallback(async () => {
    if (!config) return;
    try {
      await ensureTabsExist();
    } catch {
      // Ignora erro inicial
    }
  }, [config, ensureTabsExist]);

  // Cria explicitamente todas as abas de Avaliações para o 1º, 2º e 3º Período no Google Sheets
  // e inicializa cabeçalhos + lista de alunos nas abas novas sem alterar classificações existentes.
  const createPeriodTabs = useCallback(
    async (allStudents?: Student[]) => {
      if (!config) {
        toast.error('Ligue primeiro ao Google Sheets.');
        return;
      }
      if (isLocalId(config.spreadsheetId)) {
        toast.success('As abas de 1º, 2º e 3º Período já estão prontas no Modo Local!');
        return;
      }

      const toastId = toast.loading('A criar abas de Avaliações (1º, 2º e 3º Período) no Google Sheets...');
      try {
        await ensureTabsExist();
        const studentsList = allStudents || [];
        const cbStudents = studentsList.filter((s) => isCbOrchestra(s.orquestra));
        const secStudents = studentsList.filter((s) => !isCbOrchestra(s.orquestra));

        const periodos: Periodo[] = [1, 2, 3];
        for (const p of periodos) {
          const tabs = getEvalTabs(sheetsMeta, p);

          // Preenche lista de alunos apenas se a aba estiver vazia (só cabeçalho ou 0 linhas)
          if (cbStudents.length > 0) {
            try {
              const existingCb = await readRange(config.spreadsheetId, formatSheetRange(tabs.cbTab, 'A:G'));
              if (!existingCb || existingCb.length <= 1) {
                const rowsCb: string[][] = [
                  USER_EVAL_HEADER_CB,
                  ...cbStudents.map((s, idx) => [
                    s.numero || String(idx + 1),
                    s.nome,
                    s.grau || '',
                    s.naipe || '',
                    s.orquestra || '',
                    '',
                    '',
                  ]),
                ];
                await updateRange(config.spreadsheetId, formatSheetRange(tabs.cbTab, `A1:G${rowsCb.length}`), rowsCb);
              }
            } catch {}
          }

          if (secStudents.length > 0) {
            try {
              const existingSec = await readRange(config.spreadsheetId, formatSheetRange(tabs.secundarioTab, 'A:F'));
              if (!existingSec || existingSec.length <= 1) {
                const rowsSec: string[][] = [
                  USER_EVAL_HEADER_SEC,
                  ...secStudents.map((s, idx) => [
                    s.numero || String(idx + 1),
                    s.nome,
                    s.grau || '',
                    s.naipe || '',
                    s.orquestra || '',
                    '',
                  ]),
                ];
                await updateRange(config.spreadsheetId, formatSheetRange(tabs.secundarioTab, `A1:F${rowsSec.length}`), rowsSec);
              }
            } catch {}
          }
        }

        await refreshMeta();
        await load();
        toast.success('Abas de Avaliações (1º, 2º e 3º Período) criadas e sincronizadas no Google Sheets!', { id: toastId, duration: 5000 });
      } catch (err) {
        toast.error(
          `Erro ao criar abas: ${err instanceof Error ? err.message : 'Verifique se atualizou o código do Apps Script.'}`,
          { id: toastId, duration: 6000 }
        );
      }
    },
    [config, sheetsMeta, ensureTabsExist, refreshMeta, load]
  );

  return {
    evaluations,
    criteria,
    levelTemplates,
    detectedHeader,
    isLoading,
    evalTabs,
    load,
    updateEvaluation,
    saveSingleEvaluation,
    saveAllEvaluations,
    saveLevelTemplates,
    addEvaluation,
    removeEvaluation,
    loadCriteria,
    ensureHeaders,
    createPeriodTabs,
  };
}
