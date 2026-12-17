import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import {
  Download,
  Trash2,
  ChevronDown,
  ChevronUp,
  Settings2,
  Sparkles,
  Save,
  Search,
  CheckCircle2,
  Filter,
  Users,
  Award,
  Plus,
  Keyboard,
  GraduationCap,
  Calendar,
  FileSpreadsheet,
} from 'lucide-react';
import toast from 'react-hot-toast';
import type { Evaluation, Student, Criteria, Periodo } from '../../types';
import { PERIODOS } from '../../types';
import { groupByStudent, groupByCriteria, calcAverage, exportEvaluationsToCSV } from '../../utils/csvExport';
import {
  generateObservationText,
  LEVEL_LABELS,
  DEFAULT_LEVEL_TEMPLATES,
  getStoredLevelTemplates,
} from '../../utils/nameParser';
import { isCbOrchestra, uses20Scale, normalizeOrchestra } from '../../hooks/useEvaluations';
import { isSameOrchestra, normalizeOrchestraName, sanitizeOrchestraList, CANONICAL_ORCHESTRAS } from '../../utils/orchestras';
import LevelTemplatesModal from './LevelTemplatesModal';
import EvaluationForm from './EvaluationForm';

interface EvaluationsViewProps {
  evaluations: Evaluation[];
  students: Student[];
  criteria: Criteria[];
  orchestras?: string[];
  levelTemplates?: Record<number, string>;
  isLoading: boolean;
  onUpdateEvaluation?: (ev: Evaluation) => void;
  onSaveSingleEvaluation?: (
    student: Student,
    level: number,
    obs: string,
    rowIndex?: number,
    periodo?: Periodo
  ) => Promise<void>;
  onSaveAll?: (evals: Evaluation[], allStudents?: Student[], periodo?: Periodo) => Promise<void>;
  onCreatePeriodTabs?: (allStudents?: Student[]) => Promise<void>;
  onSaveLevelTemplates?: (newTemplates: Record<number, string>) => void;
  onAdd: (ev: Omit<Evaluation, 'id' | 'rowIndex'>) => void;
  onDelete: (ev: Evaluation) => void;
}

function studentKey(nome: string, orquestra?: string): string {
  const norm = normalizeOrchestra(orquestra);
  return `${(nome || '').trim().toLowerCase()}|${(norm || '').trim().toLowerCase()}`;
}

function getScore20Badge(score?: number | null) {
  if (score === undefined || score === null || score <= 0) return null;
  if (score >= 18) {
    return {
      label: 'Excelente',
      classes: 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800',
    };
  }
  if (score >= 14) {
    return {
      label: 'Bom',
      classes: 'bg-blue-100 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
    };
  }
  if (score >= 10) {
    return {
      label: 'Suficiente',
      classes: 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800',
    };
  }
  return {
    label: 'Insuficiente',
    classes: 'bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 border-rose-300 dark:border-rose-800',
  };
}

export default function EvaluationsView({
  evaluations,
  students,
  criteria,
  orchestras = CANONICAL_ORCHESTRAS as unknown as string[],
  levelTemplates: propLevelTemplates,
  isLoading,
  onUpdateEvaluation,
  onSaveSingleEvaluation,
  onSaveAll,
  onCreatePeriodTabs,
  onSaveLevelTemplates,
  onAdd,
  onDelete,
}: EvaluationsViewProps) {
  // Modal de edição de modelos de níveis 1 a 5
  const [showTemplatesModal, setShowTemplatesModal] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [activeTab, setActiveTab] = useState<'pauta' | 'byStudent' | 'byCriteria'>('pauta');
  const [expandedStudent, setExpandedStudent] = useState<string | null>(null);

  // Período Letivo (1º, 2º, 3º Período)
  const [selectedPeriodo, setSelectedPeriodo] = useState<Periodo>(1);

  // Filtros: 'todas' | 'cb' | 'secundario' | nome da orquestra
  const [selectedOrchestra, setSelectedOrchestra] = useState<string>('todas');
  const [search, setSearch] = useState('');
  const [selectedNaipe, setSelectedNaipe] = useState('todos');
  const [statusFilter, setStatusFilter] = useState<'todos' | 'avaliados' | 'pendentes'>('todos');

  // Estado de gravação
  const [isSaving, setIsSaving] = useState(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);

  // Modelos de observação (1 a 5)
  const [templates, setTemplates] = useState<Record<number, string>>(() => {
    return propLevelTemplates || getStoredLevelTemplates();
  });

  useEffect(() => {
    if (propLevelTemplates) {
      setTemplates(propLevelTemplates);
    }
  }, [propLevelTemplates]);

  // Mapa local de avaliações indexado por aluno
  const [evalMap, setEvalMap] = useState<Record<string, Evaluation>>({});

  // Mapa de texto para inputs de 0 a 20 (Secundário)
  const [score20Inputs, setScore20Inputs] = useState<Record<string, string>>({});

  // Referências para navegação pelo teclado na grelha 0-20
  const inputRefs = useRef<Record<number, HTMLInputElement | null>>({});
  const saveTimeoutsRef = useRef<Record<string, any>>({});

  // Avaliações filtradas pelo período selecionado
  const periodEvaluations = useMemo(
    () => evaluations.filter((ev) => (ev.periodo || 1) === selectedPeriodo),
    [evaluations, selectedPeriodo]
  );

  // Contagem de alunos avaliados por período (para badges no seletor)
  const periodCounts = useMemo(() => {
    const counts: Record<Periodo, number> = { 1: 0, 2: 0, 3: 0 };
    evaluations.forEach((ev) => {
      const p: Periodo = ev.periodo || 1;
      if (ev.pontuacao && ev.pontuacao > 0) {
        counts[p] = (counts[p] || 0) + 1;
      }
    });
    return counts;
  }, [evaluations]);

  // Sincroniza evalMap inicial com as avaliações do período selecionado
  useEffect(() => {
    const map: Record<string, Evaluation> = {};
    const sMap: Record<string, string> = {};

    periodEvaluations.forEach((ev) => {
      if ((ev.pontuacao && ev.pontuacao > 0) || (ev.observacoes && ev.observacoes.trim().length > 0)) {
        const key = studentKey(ev.nomeAluno, ev.orquestra);
        map[key] = ev;
        const keyNameOnly = studentKey(ev.nomeAluno, '');
        if (!map[keyNameOnly]) {
          map[keyNameOnly] = ev;
        }

        const is20 = uses20Scale(ev.orquestra, ev.grau);
        if (is20 && ev.pontuacao > 0) {
          sMap[key] = String(ev.classificacao20 ?? ev.pontuacao);
        }
      }
    });

    setEvalMap(map);
    setScore20Inputs(sMap);
  }, [periodEvaluations]);

  // Orquestras musicais disponíveis
  const availableOrchestras = useMemo(() => {
    return sanitizeOrchestraList([
      ...(orchestras || []),
      ...students.map((s) => s.orquestra).filter(Boolean) as string[],
    ]);
  }, [orchestras, students]);

  // Orquestras separadas por ciclo
  const cbOrchestras = useMemo(
    () => availableOrchestras.filter((o) => isCbOrchestra(o)),
    [availableOrchestras]
  );
  const secOrchestras = useMemo(
    () => availableOrchestras.filter((o) => !isCbOrchestra(o)),
    [availableOrchestras]
  );

  // Alunos filtrados por orquestra / ciclo
  const orchestraStudents = useMemo(() => {
    if (selectedOrchestra === 'todas') {
      return students;
    }
    if (selectedOrchestra === 'cb') {
      return students.filter((s) => isCbOrchestra(s.orquestra));
    }
    if (selectedOrchestra === 'secundario') {
      return students.filter((s) => !isCbOrchestra(s.orquestra));
    }
    return students.filter(
      (s) => isSameOrchestra(s.orquestra, selectedOrchestra)
    );
  }, [students, selectedOrchestra]);

  // Identificação do modo de visualização
  const isSecundarioOnly = useMemo(() => {
    if (selectedOrchestra === 'secundario') return true;
    if (selectedOrchestra !== 'todas' && selectedOrchestra !== 'cb') {
      return !isCbOrchestra(selectedOrchestra);
    }
    return false;
  }, [selectedOrchestra]);

  const isCbOnly = useMemo(() => {
    if (selectedOrchestra === 'cb') return true;
    if (selectedOrchestra !== 'todas' && selectedOrchestra !== 'secundario') {
      return isCbOrchestra(selectedOrchestra);
    }
    return false;
  }, [selectedOrchestra]);

  // Naipes disponíveis na orquestra atual
  const availableNaipes = useMemo(() => {
    const set = new Set<string>();
    orchestraStudents.forEach((s) => {
      if (s.naipe) set.add(s.naipe.trim());
    });
    return Array.from(set).sort();
  }, [orchestraStudents]);

  // Alunos filtrados pela pesquisa, naipe e estado
  const filteredStudents = useMemo(() => {
    return orchestraStudents.filter((s) => {
      // Pesquisa
      if (search) {
        const query = search.toLowerCase();
        const matchesName = s.nome.toLowerCase().includes(query);
        const matchesNaipe = s.naipe.toLowerCase().includes(query);
        const matchesGrau = (s.grau || '').toLowerCase().includes(query);
        if (!matchesName && !matchesNaipe && !matchesGrau) return false;
      }

      // Naipe
      if (selectedNaipe !== 'todos' && s.naipe.trim().toLowerCase() !== selectedNaipe.toLowerCase()) {
        return false;
      }

      // Estado de avaliação
      const ev = evalMap[studentKey(s.nome, s.orquestra)] || evalMap[studentKey(s.nome, '')];
      const isEvaluated = !!(ev && ev.pontuacao > 0);

      if (statusFilter === 'avaliados' && !isEvaluated) return false;
      if (statusFilter === 'pendentes' && isEvaluated) return false;

      return true;
    });
  }, [orchestraStudents, search, selectedNaipe, statusFilter, evalMap]);

  // Atribuição rápida de nível (1 a 5) com gravação IMEDIATA no Google Sheets
  const handleAssignLevel = (student: Student, level: number) => {
    const key = studentKey(student.nome, student.orquestra);
    const existing = evalMap[key] || evalMap[studentKey(student.nome, '')];

    const generatedObs = generateObservationText(templates[level], student, level);

    const updated: Evaluation = {
      id: existing?.id || `eval-p${selectedPeriodo}-${student.id || student.nome.toLowerCase().replace(/\s+/g, '-')}`,
      rowIndex: existing?.rowIndex ?? -1,
      periodo: selectedPeriodo,
      ordem: student.numero || existing?.ordem || '',
      nomeAluno: student.nome,
      grau: student.grau || existing?.grau || '',
      naipe: student.naipe || existing?.naipe || '',
      orquestra: student.orquestra || existing?.orquestra || '',
      pontuacao: level,
      data: new Date().toISOString().split('T')[0],
      observacoes: generatedObs,
    };

    setEvalMap((prev) => ({
      ...prev,
      [key]: updated,
      [studentKey(student.nome, '')]: updated,
    }));

    if (saveTimeoutsRef.current[key]) {
      clearTimeout(saveTimeoutsRef.current[key]);
      delete saveTimeoutsRef.current[key];
    }

    if (onSaveSingleEvaluation) {
      onSaveSingleEvaluation(student, level, generatedObs, existing?.rowIndex, selectedPeriodo).catch((e) => {
        console.error('Erro ao gravar no Google Sheets:', e);
      });
    } else if (onUpdateEvaluation) {
      onUpdateEvaluation(updated);
    }
  };

  // Alteração manual da observação pelo professor com auto-save em background
  const handleObservationChange = (student: Student, text: string) => {
    const key = studentKey(student.nome, student.orquestra);
    const existing = evalMap[key] || evalMap[studentKey(student.nome, '')];
    const targetPeriodo = selectedPeriodo;

    const updated: Evaluation = {
      id: existing?.id || `eval-p${targetPeriodo}-${student.id || student.nome.toLowerCase().replace(/\s+/g, '-')}`,
      rowIndex: existing?.rowIndex ?? -1,
      periodo: targetPeriodo,
      ordem: student.numero || existing?.ordem || '',
      nomeAluno: student.nome,
      grau: student.grau || existing?.grau || '',
      naipe: student.naipe || existing?.naipe || '',
      orquestra: student.orquestra || existing?.orquestra || '',
      pontuacao: existing?.pontuacao || 0,
      data: existing?.data || new Date().toISOString().split('T')[0],
      observacoes: text,
    };

    setEvalMap((prev) => ({
      ...prev,
      [key]: updated,
      [studentKey(student.nome, '')]: updated,
    }));

    if (onSaveSingleEvaluation) {
      if (saveTimeoutsRef.current[key]) {
        clearTimeout(saveTimeoutsRef.current[key]);
      }
      saveTimeoutsRef.current[key] = setTimeout(() => {
        onSaveSingleEvaluation(student, existing?.pontuacao || 0, text, existing?.rowIndex, targetPeriodo).catch((e) => {
          console.error('Erro no auto-save:', e);
        });
      }, 700);
    } else if (onUpdateEvaluation) {
      onUpdateEvaluation(updated);
    }
  };

  const handleObservationBlur = (student: Student) => {
    const key = studentKey(student.nome, student.orquestra);
    const ev = evalMap[key] || evalMap[studentKey(student.nome, '')];
    if (ev && onSaveSingleEvaluation) {
      if (saveTimeoutsRef.current[key]) {
        clearTimeout(saveTimeoutsRef.current[key]);
        delete saveTimeoutsRef.current[key];
      }
      onSaveSingleEvaluation(student, ev.pontuacao, ev.observacoes, ev.rowIndex, selectedPeriodo).catch((e) => {
        console.error('Erro no blur save:', e);
      });
    }
  };

  // Grava nota de 0 a 20 imediatamente (Enter, ArrowDown, Blur)
  const commitScore20 = useCallback(
    (student: Student, explicitVal?: string) => {
      const key = studentKey(student.nome, student.orquestra);
      const keyNameOnly = studentKey(student.nome, '');
      if (saveTimeoutsRef.current[key]) {
        clearTimeout(saveTimeoutsRef.current[key]);
        delete saveTimeoutsRef.current[key];
      }
      if (saveTimeoutsRef.current[keyNameOnly]) {
        clearTimeout(saveTimeoutsRef.current[keyNameOnly]);
        delete saveTimeoutsRef.current[keyNameOnly];
      }

      const valStr = explicitVal !== undefined ? explicitVal : score20Inputs[key];
      if (valStr === undefined) return;

      const clean = valStr.trim().replace(',', '.');
      const existing = evalMap[key] || evalMap[keyNameOnly];
      const isCB = isCbOrchestra(student.orquestra);
      const keepObs = isCB ? (existing?.observacoes || '') : '';

      // Se o utilizador apagou a nota (campo vazio ou 0)
      if (clean === '' || clean === '0') {
        setScore20Inputs((prev) => {
          const next = { ...prev };
          delete next[key];
          delete next[keyNameOnly];
          return next;
        });

        if (keepObs) {
          const updated: Evaluation = {
            id: existing?.id || `eval-p${selectedPeriodo}-${student.id || student.nome.toLowerCase().replace(/\s+/g, '-')}`,
            rowIndex: existing?.rowIndex ?? -1,
            periodo: selectedPeriodo,
            ordem: student.numero || existing?.ordem || '',
            nomeAluno: student.nome,
            grau: student.grau || existing?.grau || '',
            naipe: student.naipe || existing?.naipe || '',
            orquestra: student.orquestra || existing?.orquestra || '',
            pontuacao: 0,
            classificacao20: undefined,
            data: new Date().toISOString().split('T')[0],
            observacoes: keepObs,
          };
          setEvalMap((prev) => ({
            ...prev,
            [key]: updated,
            [keyNameOnly]: updated,
          }));
        } else {
          setEvalMap((prev) => {
            const next = { ...prev };
            delete next[key];
            delete next[keyNameOnly];
            return next;
          });
        }

        if (onSaveSingleEvaluation) {
          onSaveSingleEvaluation(student, 0, keepObs, existing?.rowIndex, selectedPeriodo).catch((e) => {
            console.error('Erro ao limpar nota 0-20:', e);
          });
        }
        return;
      }

      const num = parseFloat(clean);
      if (!isNaN(num) && num >= 0 && num <= 20) {
        const rounded = Math.round(num * 10) / 10;
        const updated: Evaluation = {
          id: existing?.id || `eval-p${selectedPeriodo}-${student.id || student.nome.toLowerCase().replace(/\s+/g, '-')}`,
          rowIndex: existing?.rowIndex ?? -1,
          periodo: selectedPeriodo,
          ordem: student.numero || existing?.ordem || '',
          nomeAluno: student.nome,
          grau: student.grau || existing?.grau || '',
          naipe: student.naipe || existing?.naipe || '',
          orquestra: student.orquestra || existing?.orquestra || '',
          pontuacao: rounded,
          classificacao20: rounded,
          data: new Date().toISOString().split('T')[0],
          observacoes: keepObs,
        };

        setEvalMap((prev) => ({
          ...prev,
          [key]: updated,
          [keyNameOnly]: updated,
        }));

        if (onSaveSingleEvaluation) {
          onSaveSingleEvaluation(student, rounded, keepObs, existing?.rowIndex, selectedPeriodo).catch((e) => {
            console.error('Erro ao gravar nota 0-20:', e);
          });
        }
      } else {
        toast.error('A classificação deve ser entre 0 e 20 valores.');
      }
    },
    [evalMap, onSaveSingleEvaluation, score20Inputs, selectedPeriodo]
  );

  // Digitação contínua com suporte a teclado numérico e auto-save debounced
  const handleScore20Change = (student: Student, val: string) => {
    const key = studentKey(student.nome, student.orquestra);
    const keyNameOnly = studentKey(student.nome, '');
    setScore20Inputs((prev) => ({ ...prev, [key]: val }));
    setHasUnsavedChanges(true);

    if (saveTimeoutsRef.current[key]) {
      clearTimeout(saveTimeoutsRef.current[key]);
      delete saveTimeoutsRef.current[key];
    }
    if (saveTimeoutsRef.current[keyNameOnly]) {
      clearTimeout(saveTimeoutsRef.current[keyNameOnly]);
      delete saveTimeoutsRef.current[keyNameOnly];
    }

    const clean = val.trim().replace(',', '.');
    if (clean === '' || clean === '0') {
      const isCB = isCbOrchestra(student.orquestra);
      const existing = evalMap[key] || evalMap[keyNameOnly];
      const keepObs = isCB ? (existing?.observacoes || '') : '';

      if (keepObs) {
        const updated: Evaluation = {
          id: existing?.id || `eval-${student.id || student.nome.toLowerCase().replace(/\s+/g, '-')}`,
          rowIndex: existing?.rowIndex ?? -1,
          ordem: student.numero || existing?.ordem || '',
          nomeAluno: student.nome,
          grau: student.grau || existing?.grau || '',
          naipe: student.naipe || existing?.naipe || '',
          orquestra: student.orquestra || existing?.orquestra || '',
          pontuacao: 0,
          classificacao20: undefined,
          data: new Date().toISOString().split('T')[0],
          observacoes: keepObs,
        };
        setEvalMap((prev) => ({
          ...prev,
          [key]: updated,
          [keyNameOnly]: updated,
        }));
      } else {
        setEvalMap((prev) => {
          const next = { ...prev };
          delete next[key];
          delete next[keyNameOnly];
          return next;
        });
      }

      saveTimeoutsRef.current[key] = setTimeout(() => {
        commitScore20(student, val);
      }, 500);
      return;
    }

    const num = parseFloat(clean);
    if (!isNaN(num) && num >= 0 && num <= 20) {
      const rounded = Math.round(num * 10) / 10;
      const existing = evalMap[key] || evalMap[keyNameOnly];
      const isCB = isCbOrchestra(student.orquestra);
      const keepObs = isCB ? (existing?.observacoes || '') : '';
      const targetPeriodo = selectedPeriodo;
      const updated: Evaluation = {
        id: existing?.id || `eval-p${targetPeriodo}-${student.id || student.nome.toLowerCase().replace(/\s+/g, '-')}`,
        rowIndex: existing?.rowIndex ?? -1,
        periodo: targetPeriodo,
        ordem: student.numero || existing?.ordem || '',
        nomeAluno: student.nome,
        grau: student.grau || existing?.grau || '',
        naipe: student.naipe || existing?.naipe || '',
        orquestra: student.orquestra || existing?.orquestra || '',
        pontuacao: rounded,
        classificacao20: rounded,
        data: new Date().toISOString().split('T')[0],
        observacoes: keepObs,
      };

      setEvalMap((prev) => ({
        ...prev,
        [key]: updated,
        [keyNameOnly]: updated,
      }));

      saveTimeoutsRef.current[key] = setTimeout(() => {
        if (onSaveSingleEvaluation) {
          onSaveSingleEvaluation(student, rounded, keepObs, existing?.rowIndex, targetPeriodo).catch((e) => {
            console.error('Erro no auto-save 0-20:', e);
          });
        }
      }, 700);
    }
  };

  // Navegação no teclado com Enter, Seta Baixo e Seta Cima
  const handleKeyDownScore20 = (
    e: React.KeyboardEvent<HTMLInputElement>,
    student: Student,
    currentIndex: number
  ) => {
    const inputVal = (e.currentTarget as HTMLInputElement).value;
    if (e.key === 'Enter' || e.key === 'ArrowDown') {
      e.preventDefault();
      commitScore20(student, inputVal);
      let nextIdx = currentIndex + 1;
      while (nextIdx < filteredStudents.length && !inputRefs.current[nextIdx]) {
        nextIdx++;
      }
      if (inputRefs.current[nextIdx]) {
        inputRefs.current[nextIdx]?.focus();
        inputRefs.current[nextIdx]?.select();
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      commitScore20(student, inputVal);
      let prevIdx = currentIndex - 1;
      while (prevIdx >= 0 && !inputRefs.current[prevIdx]) {
        prevIdx--;
      }
      if (inputRefs.current[prevIdx]) {
        inputRefs.current[prevIdx]?.focus();
        inputRefs.current[prevIdx]?.select();
      }
    }
  };

  // Limpar a avaliação de um aluno de forma imediata (sem apagar o aluno da base de dados)
  const handleClearEvaluation = (student: Student) => {
    const key = studentKey(student.nome, student.orquestra);
    const keyNameOnly = studentKey(student.nome, '');
    const existing = evalMap[key] || evalMap[keyNameOnly];

    if (saveTimeoutsRef.current[key]) {
      clearTimeout(saveTimeoutsRef.current[key]);
      delete saveTimeoutsRef.current[key];
    }
    if (saveTimeoutsRef.current[keyNameOnly]) {
      clearTimeout(saveTimeoutsRef.current[keyNameOnly]);
      delete saveTimeoutsRef.current[keyNameOnly];
    }

    setEvalMap((prev) => {
      const next = { ...prev };
      delete next[key];
      delete next[keyNameOnly];
      return next;
    });

    setScore20Inputs((prev) => {
      const next = { ...prev };
      delete next[key];
      delete next[keyNameOnly];
      return next;
    });

    setHasUnsavedChanges(true);

    if (onSaveSingleEvaluation) {
      onSaveSingleEvaluation(student, 0, '', existing?.rowIndex, selectedPeriodo).catch((e) => {
        console.error('Erro ao limpar avaliação no Sheets:', e);
      });
    } else if (existing && onDelete) {
      onDelete(existing);
    }
    toast.success(
      `Classificação de ${student.nome} (${selectedPeriodo}º Período) limpa. Aluno mantido na base de dados.`
    );
  };

  // Guardar todas as avaliações do período no Google Sheets sincronizando ambas as abas
  const handleSaveToSheets = async () => {
    if (!onSaveAll) return;
    setIsSaving(true);
    try {
      const evalsList = Object.values(evalMap).filter(
        (ev) => (ev.pontuacao && ev.pontuacao > 0) || (ev.observacoes && ev.observacoes.trim().length > 0)
      );
      await onSaveAll(evalsList, students, selectedPeriodo);
      setHasUnsavedChanges(false);
    } finally {
      setIsSaving(false);
    }
  };

  // Salvar modelos alterados
  const handleSaveTemplates = (newTemplates: Record<number, string>) => {
    setTemplates(newTemplates);
    if (onSaveLevelTemplates) {
      onSaveLevelTemplates(newTemplates);
    }
  };

  // Estatísticas da pauta atual
  const stats = useMemo(() => {
    const totalStudents = orchestraStudents.length;
    let evaluatedCount = 0;
    let sumScoreCb = 0;
    let countCb = 0;
    let sumScoreSec = 0;
    let countSec = 0;

    const distributionCb: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    const distributionSec = { excelente: 0, bom: 0, suficiente: 0, insuficiente: 0 };

    orchestraStudents.forEach((s) => {
      const key = studentKey(s.nome, s.orquestra);
      const ev = evalMap[key] || evalMap[studentKey(s.nome, '')];
      const is20 = uses20Scale(s.orquestra, s.grau);

      if (ev && ev.pontuacao > 0) {
        evaluatedCount++;
        if (is20) {
          countSec++;
          sumScoreSec += ev.pontuacao;
          if (ev.pontuacao >= 18) distributionSec.excelente++;
          else if (ev.pontuacao >= 14) distributionSec.bom++;
          else if (ev.pontuacao >= 10) distributionSec.suficiente++;
          else distributionSec.insuficiente++;
        } else {
          countCb++;
          sumScoreCb += ev.pontuacao;
          const lvl = Math.round(ev.pontuacao);
          if (lvl >= 1 && lvl <= 5) {
            distributionCb[lvl] = (distributionCb[lvl] || 0) + 1;
          }
        }
      }
    });

    const averageCb = countCb > 0 ? (sumScoreCb / countCb).toFixed(1) : '—';
    const averageSec = countSec > 0 ? (sumScoreSec / countSec).toFixed(1) : '—';
    const percent = totalStudents > 0 ? Math.round((evaluatedCount / totalStudents) * 100) : 0;

    return {
      totalStudents,
      evaluatedCount,
      percent,
      countCb,
      countSec,
      averageCb,
      averageSec,
      distributionCb,
      distributionSec,
    };
  }, [orchestraStudents, evalMap]);

  // Listas agrupadas para as outras abas (do período selecionado)
  const byStudent = groupByStudent(periodEvaluations);
  const byCriteria = groupByCriteria(periodEvaluations);

  return (
    <div className="p-4 sm:p-6 space-y-5">
      {/* Seletor de Período Letivo (1º, 2º, 3º Período) */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white dark:bg-gray-800 p-3 rounded-2xl border border-gray-200 dark:border-gray-700 shadow-sm">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-xl bg-orchestra-gold/15 text-orchestra-gold flex items-center justify-center flex-shrink-0">
            <Calendar size={17} />
          </div>
          <div>
            <p className="text-xs font-bold text-gray-900 dark:text-white leading-tight">
              Período Letivo
            </p>
            <p className="text-[11px] text-gray-500 dark:text-gray-400">
              Cada período tem as suas próprias abas no Google Sheets
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 bg-gray-100 dark:bg-gray-900/60 p-1 rounded-xl">
            {PERIODOS.map((per) => {
              const isActive = selectedPeriodo === per.value;
              const count = periodCounts[per.value] || 0;
              return (
                <button
                  key={per.value}
                  type="button"
                  onClick={() => {
                    setSelectedPeriodo(per.value);
                    setHasUnsavedChanges(false);
                  }}
                  className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all ${
                    isActive
                      ? 'bg-orchestra-gold text-orchestra-navy shadow-sm'
                      : 'text-gray-600 dark:text-gray-300 hover:bg-white/70 dark:hover:bg-gray-800'
                  }`}
                >
                  <span>{per.label}</span>
                  <span
                    className={`px-1.5 py-0.2 rounded-full text-[10px] font-black ${
                      isActive
                        ? 'bg-orchestra-navy/15 text-orchestra-navy'
                        : 'bg-gray-200 dark:bg-gray-700 text-gray-600 dark:text-gray-300'
                    }`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          {onCreatePeriodTabs && (
            <button
              type="button"
              onClick={() => onCreatePeriodTabs(students)}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 border border-emerald-200 dark:border-emerald-800/60 rounded-xl transition-all"
              title="Criar no Google Sheets as abas do 1º, 2º e 3º Período (sem apagar classificações existentes)"
            >
              <FileSpreadsheet size={14} />
              <span>Criar Abas (1º/2º/3º P)</span>
            </button>
          )}
        </div>
      </div>

      {/* Barra de Topo: Abas de Visualização & Ações Globais */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-1 bg-gray-100 dark:bg-gray-800 p-1 rounded-xl">
          <button
            onClick={() => setActiveTab('pauta')}
            className={`px-3 sm:px-4 py-1.5 text-xs sm:text-sm rounded-lg font-bold transition-all ${
              activeTab === 'pauta'
                ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
            }`}
          >
            Pauta por Orquestra
          </button>
          <button
            onClick={() => setActiveTab('byStudent')}
            className={`px-3 sm:px-4 py-1.5 text-xs sm:text-sm rounded-lg font-bold transition-all ${
              activeTab === 'byStudent'
                ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
            }`}
          >
            Resumo por Aluno
          </button>
          {criteria.length > 0 && (
            <button
              onClick={() => setActiveTab('byCriteria')}
              className={`px-3 sm:px-4 py-1.5 text-xs sm:text-sm rounded-lg font-bold transition-all ${
                activeTab === 'byCriteria'
                  ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                  : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
              }`}
            >
              Por Critério
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {/* Botão Configurar Textos dos Níveis (1 a 5) - Exibido apenas quando relevante (CB ou Todas) */}
          {!isSecundarioOnly && (
            <button
              onClick={() => setShowTemplatesModal(true)}
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-gray-700 dark:text-gray-200 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 border border-gray-200 dark:border-gray-700 rounded-xl transition-all shadow-sm"
              title="Personalize a frase gerada automaticamente para os níveis 1 a 5 (Curso Básico)"
            >
              <Settings2 size={15} className="text-orchestra-gold" />
              <span>Configurar Textos (1 a 5)</span>
            </button>
          )}

          {/* Botão Guardar no Google Sheets */}
          {onSaveAll && (
            <button
              onClick={handleSaveToSheets}
              disabled={isSaving}
              className={`flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl transition-all shadow-sm ${
                hasUnsavedChanges
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white animate-pulse'
                  : 'bg-orchestra-gold hover:bg-orchestra-gold-light text-orchestra-navy'
              } disabled:opacity-50`}
            >
              <Save size={15} />
              <span>{isSaving ? 'A guardar...' : hasUnsavedChanges ? 'Guardar no Sheets *' : 'Guardar no Sheets'}</span>
            </button>
          )}

          {/* Botão Exportar CSV */}
          <button
            onClick={() => {
              const currentList = Object.values(evalMap);
              exportEvaluationsToCSV(
                currentList.length > 0 ? currentList : periodEvaluations,
                `avaliacoes_${selectedPeriodo}_periodo.csv`
              );
            }}
            disabled={periodEvaluations.length === 0 && Object.keys(evalMap).length === 0}
            className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-gray-600 dark:text-gray-400 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 border border-gray-200 dark:border-gray-700 rounded-xl transition-all disabled:opacity-40"
          >
            <Download size={14} />
            <span className="hidden sm:inline">Exportar CSV</span>
          </button>

          <button
            onClick={() => setShowAddForm(true)}
            className="flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-gray-700 dark:text-gray-300 hover:text-gray-900 bg-gray-100 dark:bg-gray-800 rounded-xl transition-all"
            title="Adicionar avaliação avulsa com formulário"
          >
            <Plus size={14} />
            <span className="hidden sm:inline">Nova</span>
          </button>
        </div>
      </div>

      {activeTab === 'pauta' ? (
        <div className="space-y-4">
          {/* Seletor de Ciclos e Orquestras */}
          <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-thin">
            <button
              onClick={() => {
                setSelectedOrchestra('todas');
                setSelectedNaipe('todos');
              }}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all ${
                selectedOrchestra === 'todas'
                  ? 'bg-orchestra-gold text-orchestra-navy shadow-sm'
                  : 'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 border border-gray-200 dark:border-gray-700'
              }`}
            >
              Todas ({students.length})
            </button>

            <span className="h-5 w-px bg-gray-200 dark:bg-gray-700" />

            {/* Grupo Curso Básico */}
            <div className="flex items-center gap-1 bg-amber-500/5 dark:bg-amber-500/10 p-1 rounded-xl border border-amber-500/20">
              <button
                onClick={() => {
                  setSelectedOrchestra('cb');
                  setSelectedNaipe('todos');
                }}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap transition-all flex items-center gap-1 ${
                  selectedOrchestra === 'cb'
                    ? 'bg-amber-500 text-white shadow-sm'
                    : 'text-amber-800 dark:text-amber-300 hover:bg-amber-500/10'
                }`}
                title="Filtrar todas as orquestras do Curso Básico (Níveis 1 a 5)"
              >
                <GraduationCap size={13} />
                <span>Básico (1-5)</span>
              </button>
              {cbOrchestras.map((orch) => {
                const count = students.filter(
                  (s) => (s.orquestra || '').trim().toLowerCase() === orch.toLowerCase()
                ).length;
                return (
                  <button
                    key={orch}
                    onClick={() => {
                      setSelectedOrchestra(orch);
                      setSelectedNaipe('todos');
                    }}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold whitespace-nowrap transition-all ${
                      selectedOrchestra === orch
                        ? 'bg-amber-600 text-white shadow-sm'
                        : 'bg-white/80 dark:bg-gray-800/80 text-gray-700 dark:text-gray-300 hover:bg-white dark:hover:bg-gray-800'
                    }`}
                  >
                    {orch} ({count})
                  </button>
                );
              })}
            </div>

            <span className="h-5 w-px bg-gray-200 dark:bg-gray-700" />

            {/* Grupo Secundário */}
            <div className="flex items-center gap-1 bg-blue-500/5 dark:bg-blue-500/10 p-1 rounded-xl border border-blue-500/20">
              <button
                onClick={() => {
                  setSelectedOrchestra('secundario');
                  setSelectedNaipe('todos');
                }}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap transition-all flex items-center gap-1 ${
                  selectedOrchestra === 'secundario'
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-blue-800 dark:text-blue-300 hover:bg-blue-500/10'
                }`}
                title="Filtrar todas as orquestras do Secundário (0 a 20 valores)"
              >
                <Award size={13} />
                <span>Secundário (0-20)</span>
              </button>
              {secOrchestras.map((orch) => {
                const count = students.filter(
                  (s) => (s.orquestra || '').trim().toLowerCase() === orch.toLowerCase()
                ).length;
                return (
                  <button
                    key={orch}
                    onClick={() => {
                      setSelectedOrchestra(orch);
                      setSelectedNaipe('todos');
                    }}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold whitespace-nowrap transition-all ${
                      selectedOrchestra === orch
                        ? 'bg-blue-600 text-white shadow-sm'
                        : 'bg-white/80 dark:bg-gray-800/80 text-gray-700 dark:text-gray-300 hover:bg-white dark:hover:bg-gray-800'
                    }`}
                  >
                    {orch} ({count})
                  </button>
                );
              })}
            </div>
          </div>

          {/* Cards de Resumo Estatístico */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-3.5 flex items-center justify-between">
              <div>
                <p className="text-[11px] font-medium text-gray-400">Total Alunos</p>
                <p className="text-xl font-black text-gray-900 dark:text-white mt-0.5">
                  {stats.totalStudents}
                </p>
              </div>
              <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-900/30 text-blue-600 flex items-center justify-center">
                <Users size={18} />
              </div>
            </div>

            <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-3.5 flex items-center justify-between">
              <div>
                <p className="text-[11px] font-medium text-gray-400">Avaliados</p>
                <p className="text-xl font-black text-emerald-600 dark:text-emerald-400 mt-0.5">
                  {stats.evaluatedCount} <span className="text-xs font-semibold text-gray-400">({stats.percent}%)</span>
                </p>
              </div>
              <div className="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 flex items-center justify-center">
                <CheckCircle2 size={18} />
              </div>
            </div>

            {/* Média */}
            <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-3.5 flex items-center justify-between">
              <div>
                <p className="text-[11px] font-medium text-gray-400">
                  {stats.countSec > 0 && stats.countCb > 0
                    ? 'Médias (1-5 / 0-20)'
                    : stats.countSec > 0
                    ? 'Média (0 a 20)'
                    : 'Média (1 a 5)'}
                </p>
                {stats.countSec > 0 && stats.countCb > 0 ? (
                  <div className="flex items-center gap-2 mt-0.5">
                    <span className="text-sm font-black text-amber-500">★ {stats.averageCb}</span>
                    <span className="text-gray-300 dark:text-gray-600">|</span>
                    <span className="text-sm font-black text-blue-600 dark:text-blue-400">{stats.averageSec} / 20</span>
                  </div>
                ) : stats.countSec > 0 ? (
                  <p className="text-xl font-black text-blue-600 dark:text-blue-400 mt-0.5 flex items-center gap-1">
                    {stats.averageSec} <span className="text-xs text-gray-400 font-semibold">/ 20</span>
                  </p>
                ) : (
                  <p className="text-xl font-black text-amber-500 mt-0.5 flex items-center gap-1">
                    {stats.averageCb} <span className="text-xs">★</span>
                  </p>
                )}
              </div>
              <div className="w-9 h-9 rounded-xl bg-amber-50 dark:bg-amber-900/30 text-amber-500 flex items-center justify-center">
                <Award size={18} />
              </div>
            </div>

            {/* Distribuição */}
            <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-3.5 flex flex-col justify-center">
              {stats.countSec > 0 && stats.countCb === 0 ? (
                <>
                  <p className="text-[10px] font-medium text-gray-400 mb-1">Escalões (0 a 20)</p>
                  <div className="grid grid-cols-4 gap-1 text-center">
                    <span className="text-[9px] font-bold py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300" title="18 a 20 valores">
                      18-20: {stats.distributionSec.excelente}
                    </span>
                    <span className="text-[9px] font-bold py-0.5 rounded bg-blue-100 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300" title="14 a 17.9 valores">
                      14-17: {stats.distributionSec.bom}
                    </span>
                    <span className="text-[9px] font-bold py-0.5 rounded bg-amber-100 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300" title="10 a 13.9 valores">
                      10-13: {stats.distributionSec.suficiente}
                    </span>
                    <span className="text-[9px] font-bold py-0.5 rounded bg-rose-100 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300" title="Menor que 10">
                      &lt;10: {stats.distributionSec.insuficiente}
                    </span>
                  </div>
                </>
              ) : (
                <>
                  <p className="text-[10px] font-medium text-gray-400 mb-1">
                    {stats.countSec > 0 ? 'Distribuição Níveis (1 a 5)' : 'Distribuição (1 a 5)'}
                  </p>
                  <div className="flex items-center gap-1">
                    {[5, 4, 3, 2, 1].map((lvl) => (
                      <span
                        key={lvl}
                        className="flex-1 text-center text-[10px] font-bold py-0.5 rounded bg-gray-100 dark:bg-gray-700/60 text-gray-600 dark:text-gray-300"
                        title={`Nível ${lvl}: ${stats.distributionCb[lvl] || 0} alunos`}
                      >
                        {lvl}: {stats.distributionCb[lvl] || 0}
                      </span>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Dica para inserção rápida */}
          {(isSecundarioOnly || filteredStudents.some((s) => uses20Scale(s.orquestra, s.grau))) && (
            <div className="flex items-center gap-2 px-3.5 py-2 bg-blue-50/70 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800/40 rounded-xl text-xs">
              <Keyboard size={15} className="text-blue-500 shrink-0" />
              <span>
                <strong>Teclado Numérico Ativo:</strong> Nos alunos com escala de <strong>0 a 20 valores</strong>, digite a nota e prima <kbd className="px-1.5 py-0.5 rounded bg-white dark:bg-gray-800 border border-blue-200 dark:border-blue-700 font-mono text-[10px] font-bold shadow-xs">Enter</kbd> ou <kbd className="px-1.5 py-0.5 rounded bg-white dark:bg-gray-800 border border-blue-200 dark:border-blue-700 font-mono text-[10px] font-bold shadow-xs">↓</kbd> para avançar instantaneamente. Para limpar uma nota, apague o valor do campo ou clique no ícone do lixo.
              </span>
            </div>
          )}

          {/* Filtros Secundários: Pesquisa, Naipe, Estado */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-white dark:bg-gray-800 p-3 rounded-xl border border-gray-200 dark:border-gray-700">
            <div className="relative w-full sm:w-72">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                type="text"
                placeholder="Pesquisar por aluno, naipe ou grau..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full pl-9 pr-3 py-1.5 text-xs bg-gray-50 dark:bg-gray-700/50 border border-gray-200 dark:border-gray-600 rounded-lg text-gray-900 dark:text-white placeholder-gray-400 focus:outline-none focus:ring-1 focus:ring-orchestra-gold"
              />
            </div>

            <div className="flex items-center gap-2 w-full sm:w-auto justify-between sm:justify-end">
              {/* Dropdown de Naipe */}
              <div className="flex items-center gap-1.5 text-xs">
                <Filter size={13} className="text-gray-400" />
                <select
                  value={selectedNaipe}
                  onChange={(e) => setSelectedNaipe(e.target.value)}
                  className="px-2.5 py-1.5 text-xs bg-gray-50 dark:bg-gray-700/50 border border-gray-200 dark:border-gray-600 rounded-lg text-gray-900 dark:text-white focus:outline-none focus:ring-1 focus:ring-orchestra-gold"
                >
                  <option value="todos">Todos os Naipes ({availableNaipes.length})</option>
                  {availableNaipes.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </div>

              {/* Filtro de Estado */}
              <div className="inline-flex bg-gray-100 dark:bg-gray-700/50 p-0.5 rounded-lg text-xs">
                <button
                  type="button"
                  onClick={() => setStatusFilter('todos')}
                  className={`px-2 py-1 rounded text-[11px] font-semibold transition-all ${
                    statusFilter === 'todos'
                      ? 'bg-white dark:bg-gray-800 text-gray-900 dark:text-white shadow-sm'
                      : 'text-gray-500 hover:text-gray-900 dark:hover:text-white'
                  }`}
                >
                  Todos
                </button>
                <button
                  type="button"
                  onClick={() => setStatusFilter('avaliados')}
                  className={`px-2 py-1 rounded text-[11px] font-semibold transition-all ${
                    statusFilter === 'avaliados'
                      ? 'bg-white dark:bg-gray-800 text-emerald-600 dark:text-emerald-400 shadow-sm'
                      : 'text-gray-500 hover:text-gray-900 dark:hover:text-white'
                  }`}
                >
                  Avaliados
                </button>
                <button
                  type="button"
                  onClick={() => setStatusFilter('pendentes')}
                  className={`px-2 py-1 rounded text-[11px] font-semibold transition-all ${
                    statusFilter === 'pendentes'
                      ? 'bg-white dark:bg-gray-800 text-amber-600 dark:text-amber-400 shadow-sm'
                      : 'text-gray-500 hover:text-gray-900 dark:hover:text-white'
                  }`}
                >
                  Por Avaliar
                </button>
              </div>
            </div>
          </div>

          {/* Tabela Pauta de Avaliação */}
          <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-gray-50 dark:bg-gray-900/60 border-b border-gray-200 dark:border-gray-700 text-gray-500 dark:text-gray-400 uppercase text-[10px] tracking-wider">
                    <th className="py-3 px-3 w-12 text-center">#</th>
                    <th className="py-3 px-4 min-w-[180px]">Nome do Aluno</th>
                    <th className="py-3 px-3 min-w-[90px]">Grau</th>
                    <th className="py-3 px-3 min-w-[120px]">Naipe</th>
                    <th className="py-3 px-3 min-w-[100px]">Orquestra</th>

                    {isSecundarioOnly ? (
                      <th className="py-3 px-4 min-w-[240px] text-center">Classificação Final (0 a 20)</th>
                    ) : (
                      <>
                        <th className="py-3 px-4 min-w-[210px] text-center">Classificação</th>
                        <th className="py-3 px-4 min-w-[260px]">Observações</th>
                      </>
                    )}

                    <th className="py-3 px-2 w-10 text-center"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-gray-700/60">
                  {isLoading ? (
                    <tr>
                      <td colSpan={isSecundarioOnly ? 7 : 8} className="py-12 text-center text-gray-400">
                        A carregar alunos e avaliações...
                      </td>
                    </tr>
                  ) : filteredStudents.length === 0 ? (
                    <tr>
                      <td colSpan={isSecundarioOnly ? 7 : 8} className="py-12 text-center text-gray-400">
                        Nenhum aluno encontrado para os filtros selecionados.
                      </td>
                    </tr>
                  ) : (
                    filteredStudents.map((student, idx) => {
                      const key = studentKey(student.nome, student.orquestra);
                      const ev = evalMap[key] || evalMap[studentKey(student.nome, '')];
                      const currentScore = ev?.pontuacao || 0;
                      const currentObs = ev?.observacoes || '';
                      const isChefe = student.chefeNaipe && /chefe|sim/i.test(student.chefeNaipe);
                      const isCB = isCbOrchestra(student.orquestra);
                      const is20 = uses20Scale(student.orquestra, student.grau);

                      return (
                        <tr
                          key={`${student.id || student.nome}-${idx}`}
                          className={`hover:bg-gray-50/70 dark:hover:bg-gray-700/30 transition-colors ${
                            currentScore > 0 ? (is20 ? 'bg-blue-500/[0.02]' : 'bg-amber-500/[0.02]') : ''
                          }`}
                        >
                          {/* Ordem */}
                          <td className="py-3 px-3 text-center text-gray-400 font-mono text-[11px]">
                            {student.numero || idx + 1}
                          </td>

                          {/* Nome do Aluno */}
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-1.5">
                              <span className="font-bold text-gray-900 dark:text-white">
                                {student.nome}
                              </span>
                              {isChefe && (
                                <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800">
                                  Chefe
                                </span>
                              )}
                            </div>
                          </td>

                          {/* Grau */}
                          <td className="py-3 px-3">
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300">
                              {student.grau || '—'}
                            </span>
                          </td>

                          {/* Naipe */}
                          <td className="py-3 px-3">
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800/50">
                              {student.naipe || '—'}
                            </span>
                          </td>

                          {/* Orquestra */}
                          <td className="py-3 px-3">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                                isCB
                                  ? 'bg-amber-50 dark:bg-amber-950/40 text-orchestra-gold border-amber-200 dark:border-amber-800/40'
                                  : 'bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 border-blue-200 dark:border-blue-800/40'
                              }`}
                            >
                              {student.orquestra || selectedOrchestra}
                            </span>
                          </td>

                          {/* Classificação / Pontuação */}
                          {!is20 ? (
                            /* Modo Curso Básico: Níveis 1 a 5 */
                            <td className="py-3 px-4">
                              <div className="flex items-center justify-center gap-1.5">
                                {[1, 2, 3, 4, 5].map((lvl) => {
                                  const isSelected = currentScore === lvl;
                                  let btnClasses =
                                    'w-8 h-8 sm:w-9 sm:h-9 rounded-xl text-xs sm:text-sm font-bold transition-all border flex items-center justify-center active:scale-95 ';

                                  if (isSelected) {
                                    if (lvl === 5) {
                                      btnClasses +=
                                        'bg-emerald-600 text-white border-emerald-700 shadow-md scale-105';
                                    } else if (lvl === 4) {
                                      btnClasses +=
                                        'bg-blue-600 text-white border-blue-700 shadow-md scale-105';
                                    } else if (lvl === 3) {
                                      btnClasses +=
                                        'bg-amber-500 text-white border-amber-600 shadow-md scale-105';
                                    } else if (lvl === 2) {
                                      btnClasses +=
                                        'bg-orange-500 text-white border-orange-600 shadow-md scale-105';
                                    } else {
                                      btnClasses +=
                                        'bg-rose-600 text-white border-rose-700 shadow-md scale-105';
                                    }
                                  } else {
                                    btnClasses +=
                                      'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:border-orchestra-gold hover:text-orchestra-gold hover:bg-amber-50/50 dark:hover:bg-amber-950/20';
                                  }

                                  return (
                                    <button
                                      key={lvl}
                                      type="button"
                                      onClick={() => handleAssignLevel(student, lvl)}
                                      className={btnClasses}
                                      title={`Atribuir nível ${lvl} (${LEVEL_LABELS[lvl]?.label}) e gerar observação`}
                                    >
                                      {lvl}
                                    </button>
                                  );
                                })}
                              </div>
                            </td>
                          ) : (
                            /* Modo 0 a 20 valores (Secundário & Académica 6º ao 8º Grau) com teclado numérico */
                            <td className="py-3 px-4">
                              <div className="flex items-center justify-center gap-3">
                                <div className="relative">
                                  <input
                                    ref={(el) => {
                                      inputRefs.current[idx] = el;
                                    }}
                                    type="text"
                                    inputMode="decimal"
                                    value={
                                      score20Inputs[key] !== undefined
                                        ? score20Inputs[key]
                                        : currentScore > 0
                                        ? String(currentScore)
                                        : ''
                                    }
                                    onChange={(e) => handleScore20Change(student, e.target.value)}
                                    onKeyDown={(e) => handleKeyDownScore20(e, student, idx)}
                                    onBlur={(e) => commitScore20(student, e.target.value)}
                                    placeholder="0 - 20"
                                    className={`w-20 sm:w-24 px-3 py-1.5 text-center text-sm font-black font-mono rounded-lg border transition-all ${
                                      currentScore > 0
                                        ? 'bg-blue-50/60 dark:bg-blue-950/40 border-blue-400 dark:border-blue-600 text-blue-900 dark:text-blue-100 shadow-xs'
                                        : 'bg-gray-50 dark:bg-gray-700/60 border-gray-200 dark:border-gray-600 text-gray-900 dark:text-white'
                                    } focus:bg-white dark:focus:bg-gray-700 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 focus:outline-none`}
                                  />
                                </div>
                                {currentScore > 0 ? (
                                  (() => {
                                    const badge = getScore20Badge(currentScore);
                                    return badge ? (
                                      <span className={`px-2 py-0.5 rounded text-[10px] font-bold border whitespace-nowrap ${badge.classes}`}>
                                        {badge.label}
                                      </span>
                                    ) : null;
                                  })()
                                ) : (
                                  <span className="text-[10px] text-gray-400 italic whitespace-nowrap">
                                    Por avaliar
                                  </span>
                                )}
                              </div>
                            </td>
                          )}

                          {/* Observações (Apenas exibidas se não for exclusivamente Secundário) */}
                          {!isSecundarioOnly && (
                            <td className="py-2 px-4">
                              {isCB ? (
                                <div className="relative group">
                                  <input
                                    type="text"
                                    value={currentObs}
                                    onChange={(e) => handleObservationChange(student, e.target.value)}
                                    onBlur={() => handleObservationBlur(student)}
                                    placeholder={
                                      is20
                                        ? 'Observações sobre o desempenho do aluno...'
                                        : 'Clique num nível (1-5) para gerar ou escreva aqui...'
                                    }
                                    className="w-full px-2.5 py-1.5 text-xs bg-transparent hover:bg-white dark:hover:bg-gray-700/60 focus:bg-white dark:focus:bg-gray-700 border border-transparent hover:border-gray-200 dark:hover:border-gray-600 focus:border-orchestra-gold rounded-lg text-gray-900 dark:text-white placeholder-gray-400 focus:outline-none focus:ring-1 focus:ring-orchestra-gold transition-all"
                                  />
                                  {currentScore > 0 && !is20 && (
                                    <Sparkles
                                      size={12}
                                      className="absolute right-2 top-1/2 -translate-y-1/2 text-amber-500 opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity"
                                    />
                                  )}
                                </div>
                              ) : (
                                <span className="text-[11px] text-gray-400 italic bg-gray-50 dark:bg-gray-700/40 px-2 py-1 rounded">
                                  Apenas classificação (0 a 20)
                                </span>
                              )}
                            </td>
                          )}

                          {/* Ação Limpar */}
                          <td className="py-3 px-2 text-center">
                            {currentScore > 0 || currentObs ? (
                              <button
                                type="button"
                                onClick={() => handleClearEvaluation(student)}
                                className="p-1 text-gray-300 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/30 rounded transition-all"
                                title="Limpar classificação (o aluno permanece na base de dados)"
                              >
                                <Trash2 size={13} />
                              </button>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : activeTab === 'byStudent' ? (
        // Resumo agrupado por aluno
        <div className="space-y-3">
          {Object.entries(byStudent)
            .sort()
            .map(([studentName, evs]) => {
              const studentOrch = evs[0]?.orquestra;
              const studentGrau = evs[0]?.grau;
              const is20 = uses20Scale(studentOrch, studentGrau);
              const validEvs = evs.filter((e) => e.pontuacao > 0);
              const avg = validEvs.length > 0
                ? validEvs.reduce((sum, e) => sum + e.pontuacao, 0) / validEvs.length
                : 0;
              const isExpanded = expandedStudent === studentName;

              return (
                <div
                  key={studentName}
                  className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 overflow-hidden"
                >
                  <button
                    onClick={() => setExpandedStudent(isExpanded ? null : studentName)}
                    className="w-full flex items-center justify-between p-4 hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors"
                  >
                    <div>
                      <p className="font-bold text-gray-900 dark:text-white text-left text-sm">
                        {studentName}
                      </p>
                      <p className="text-xs text-gray-400">
                        {evs[0]?.naipe} · {studentOrch || ''} {studentGrau ? `(${studentGrau})` : ''} · {evs.length} registo(s)
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="text-right">
                        {!is20 ? (
                          <span className="text-amber-500 text-sm font-bold">
                            ★ {avg > 0 ? avg.toFixed(1) : '—'}
                          </span>
                        ) : (
                          <span className="text-blue-600 dark:text-blue-400 text-sm font-bold">
                            {avg > 0 ? avg.toFixed(1) : '—'} <span className="text-xs text-gray-400">/ 20</span>
                          </span>
                        )}
                        <p className="text-[10px] text-gray-400">{evs.length} registo(s)</p>
                      </div>
                      {isExpanded ? (
                        <ChevronUp size={16} className="text-gray-400" />
                      ) : (
                        <ChevronDown size={16} className="text-gray-400" />
                      )}
                    </div>
                  </button>

                  {isExpanded && (
                    <div className="border-t border-gray-100 dark:border-gray-700 divide-y divide-gray-100 dark:divide-gray-700">
                      {evs.map((ev) => {
                        const evIs20 = uses20Scale(ev.orquestra, ev.grau);
                        const badge20 = evIs20 ? getScore20Badge(ev.pontuacao) : null;
                        return (
                          <div key={ev.id} className="flex items-center justify-between px-4 py-3 text-xs">
                            <div>
                              <p className="font-semibold text-gray-900 dark:text-white">
                                {ev.criterio || (!evIs20 ? `Classificação: Nível ${ev.pontuacao}` : `Classificação Final`)}
                              </p>
                              {ev.observacoes && (
                                <p className="text-gray-500 dark:text-gray-400 mt-0.5 italic">
                                  "{ev.observacoes}"
                                </p>
                              )}
                            </div>
                            <div className="flex items-center gap-3">
                              {!evIs20 ? (
                                <span className="font-bold text-amber-500">
                                  Nível {ev.pontuacao}
                                </span>
                              ) : (
                                <div className="flex items-center gap-2">
                                  <span className="font-bold text-blue-600 dark:text-blue-400 text-sm">
                                    {ev.pontuacao} / 20
                                  </span>
                                  {badge20 && (
                                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${badge20.classes}`}>
                                      {badge20.label}
                                    </span>
                                  )}
                                </div>
                              )}
                              <button
                                onClick={() => onDelete(ev)}
                                className="p-1.5 text-gray-300 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/30 rounded transition-all"
                                title="Limpar classificação (o aluno permanece na base de dados)"
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
        </div>
      ) : (
        // Resumo por Critério
        <div className="space-y-3">
          {Object.entries(byCriteria)
            .sort()
            .map(([criteriaName, evs]) => {
              const avg = calcAverage(evs);
              return (
                <div
                  key={criteriaName}
                  className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-4"
                >
                  <div className="flex items-center justify-between mb-3">
                    <div>
                      <p className="font-bold text-gray-900 dark:text-white">{criteriaName}</p>
                      <p className="text-xs text-gray-400">{evs.length} avaliações</p>
                    </div>
                    <div className="text-right">
                      <p className="text-xs text-amber-400 font-bold">Média: {avg.toFixed(1)} / 5</p>
                    </div>
                  </div>
                  <div className="space-y-1">
                    {evs
                      .sort((a, b) => b.pontuacao - a.pontuacao)
                      .map((ev) => (
                        <div key={ev.id} className="flex items-center gap-3 text-xs">
                          <span className="text-gray-700 dark:text-gray-300 flex-1">
                            {ev.nomeAluno}
                          </span>
                          <span className="font-bold text-amber-500">Nível {ev.pontuacao}</span>
                          <span className="text-gray-400 text-[10px] w-20 text-right">{ev.data}</span>
                        </div>
                      ))}
                  </div>
                </div>
              );
            })}
        </div>
      )}

      {/* Modal de Configuração dos Níveis 1 a 5 */}
      {showTemplatesModal && (
        <LevelTemplatesModal
          templates={templates}
          onSave={handleSaveTemplates}
          onClose={() => setShowTemplatesModal(false)}
        />
      )}

      {/* Formulário modal para nova avaliação avulsa */}
      {showAddForm && (
        <EvaluationForm
          students={students}
          criteria={criteria}
          onSave={(ev) => onAdd({ ...ev, periodo: selectedPeriodo })}
          onClose={() => setShowAddForm(false)}
        />
      )}
    </div>
  );
}

