/**
 * Google Sheets API v4 wrapper + Local Storage Engine + Google Apps Script Web App Bridge
 */

import { getAccessToken } from './googleAuth';
import { safeStorage } from '../utils/storage';

const BASE_URL = 'https://sheets.googleapis.com/v4/spreadsheets';

export const LOCAL_STORAGE_ID = 'local-storage';

export function isLocalId(id: string): boolean {
  return id === LOCAL_STORAGE_ID || id.startsWith('local');
}

export function isAppsScript(id: string): boolean {
  return typeof id === 'string' && id.includes('script.google.com');
}

// ─── Código do Google Apps Script (Pronto a Copiar) ──────────────────────────

export const GOOGLE_APPS_SCRIPT_CODE = `// ============================================================
// OrquestraApp — Script de Ligação com o Google Sheets
// ============================================================
// Instruções:
// 1. No teu Google Sheet, vai a Extensões > Apps Script
// 2. Apaga o código existente e cola este código todo
// 3. Clica em 'Implementar' (canto superior direito) > 'Nova implementação'
// 4. Clica no ícone da roda dentada ao lado de 'Selecionar tipo' > 'Aplicação Web'
// 5. Configura:
//    - Descrição: OrquestraApp API
//    - Executar como: Eu (o teu email)
//    - Quem tem acesso: Qualquer pessoa (Anyone)
// 6. Clica em 'Implementar', autoriza o acesso e COPIA O URL gerado!
// ============================================================

function doGet(e) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  e = e || { parameter: {} };
  var sheetName = e.parameter.sheet;
  var action = e.parameter.action;

  if (action === 'getMeta') {
    var sheets = ss.getSheets().map(function(s, idx) {
      return { properties: { sheetId: idx, title: s.getName() } };
    });
    return jsonResponse({ title: ss.getName(), sheets: sheets });
  }

  if (sheetName) {
    var sheet = findSheet(ss, sheetName);
    if (!sheet) {
      sheet = initDefaultSheet(ss, sheetName);
    }
    var values = sheet.getDataRange().getValues();
    var displayValues = sheet.getDataRange().getDisplayValues();
    var formatted = values.map(function(row, rIdx) {
      return row.map(function(cell, cIdx) {
        var disp = (displayValues && displayValues[rIdx]) ? String(displayValues[rIdx][cIdx]).trim() : '';
        if (cell instanceof Date) {
          // Se o ano for <= 1900, o utilizador introduziu uma hora (ex: 15:00 ou 16h00)
          if (cell.getFullYear() <= 1900) {
            if (disp && (disp.indexOf(':') !== -1 || disp.indexOf('h') !== -1 || disp.indexOf('.') !== -1)) {
              return disp;
            }
            return Utilities.formatDate(cell, ss.getSpreadsheetTimeZone(), "HH:mm");
          }
          if (cell.getHours() !== 0 || cell.getMinutes() !== 0) {
            return Utilities.formatDate(cell, ss.getSpreadsheetTimeZone(), "yyyy-MM-dd HH:mm");
          }
          return Utilities.formatDate(cell, ss.getSpreadsheetTimeZone(), "yyyy-MM-dd");
        }
        return disp || String(cell);
      });
    });
    return jsonResponse({ values: formatted });
  }

  var result = {};
  ss.getSheets().forEach(function(s) {
    result[s.getName()] = s.getDataRange().getDisplayValues();
  });
  return jsonResponse(result);
}

function doPost(e) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var data = JSON.parse(e.postData.contents);
  var action = data.action;
  var sheetName = data.sheet;
  var sheet = findSheet(ss, sheetName);

  if (!sheet) {
    sheet = initDefaultSheet(ss, sheetName, data.headers);
  }

  if (action === 'ensureSheet') {
    if (sheet.getLastRow() === 0 && data.headers && data.headers.length > 0) {
      sheet.appendRow(data.headers);
    }
    return jsonResponse({ success: true, sheet: sheet.getName() });
  }

  if (action === 'clear') {
    sheet.clearContents();
    return jsonResponse({ success: true });
  }

  if (action === 'append') {
    data.values.forEach(function(row) {
      sheet.appendRow(row);
    });
    return jsonResponse({ success: true });
  }

  if (action === 'update') {
    if (data.range) {
      try {
        var cleanRange = String(data.range);
        if (cleanRange.indexOf('!') !== -1) {
          cleanRange = cleanRange.split('!')[1].replace(/^'+|'+$/g, '');
        }
        var targetRng = sheet.getRange(cleanRange);
        if (targetRng) {
          targetRng.setValues(data.values);
          return jsonResponse({ success: true });
        }
      } catch (err) {}
    }
    if (data.rowIndex) {
      var row = data.values[0];
      sheet.getRange(data.rowIndex, 1, 1, row.length).setValues([row]);
    } else if (data.values && data.values.length) {
      var numRows = data.values.length;
      var numCols = data.values[0].length;
      sheet.getRange(1, 1, numRows, numCols).setValues(data.values);
    }
    return jsonResponse({ success: true });
  }

  if (action === 'delete') {
    var rowIndex = data.rowIndex;
    if (rowIndex > 0 && rowIndex <= sheet.getLastRow()) {
      sheet.deleteRow(rowIndex);
    }
    return jsonResponse({ success: true });
  }

  return jsonResponse({ success: false, error: 'Unknown action' });
}

function extractPeriodTag(str) {
  var s = String(str || '').toLowerCase();
  if (s.indexOf('2º') !== -1 || s.indexOf('2°') !== -1 || s.indexOf('2p') !== -1 || s.indexOf('2 periodo') !== -1 || s.indexOf('2 período') !== -1) return '2';
  if (s.indexOf('3º') !== -1 || s.indexOf('3°') !== -1 || s.indexOf('3p') !== -1 || s.indexOf('3 periodo') !== -1 || s.indexOf('3 período') !== -1) return '3';
  if (s.indexOf('1º') !== -1 || s.indexOf('1°') !== -1 || s.indexOf('1p') !== -1 || s.indexOf('1 periodo') !== -1 || s.indexOf('1 período') !== -1) return '1';
  return '';
}

function findSheet(ss, name) {
  if (!name) return null;
  var direct = ss.getSheetByName(name);
  if (direct) return direct;
  var clean = String(name).trim().toLowerCase();
  var targetPeriod = extractPeriodTag(clean);
  var sheets = ss.getSheets();
  // 1. Correspondência exata (case-insensitive)
  for (var i = 0; i < sheets.length; i++) {
    var cur = sheets[i].getName().trim().toLowerCase();
    if (cur === clean) return sheets[i];
  }
  // 2. Correspondência parcial apenas se tiverem o mesmo período (evita colidir "Provas 2º Período" com "Provas")
  for (var j = 0; j < sheets.length; j++) {
    var cur2 = sheets[j].getName().trim().toLowerCase();
    var curPeriod = extractPeriodTag(cur2);
    if (curPeriod !== targetPeriod) continue;
    if (cur2.indexOf(clean) !== -1 || clean.indexOf(cur2) !== -1) {
      return sheets[j];
    }
  }
  return null;
}

function initDefaultSheet(ss, name, customHeaders) {
  var sheet = ss.insertSheet(name);
  var evalCbHeader = ['Ordem', 'Nome Aluno', 'Grau', 'Naipe', 'Orquestra', 'Nível', 'Observações'];
  var evalSecHeader = ['Ordem', 'Nome Aluno', 'Grau', 'Naipe', 'Orquestra', 'Classificação Final', 'Observações'];
  var provasHeader = ['Ordem', 'Nome Aluno', 'Naipe', 'Orquestra', 'Afinação', 'Precisão Rítmica', 'Tempo', 'Articulação', 'Dinâmicas', 'Fraseado', 'Timbre', 'Classificação final'];
  var headers = {
    'Académica': ['Nome', 'Chefes de Naipe', 'Grau', 'Naipe', 'Ativo'],
    'Juvenil': ['Nome', 'Chefes de Naipe', 'Grau', 'Naipe', 'Ativo'],
    'Artave': ['Nome', 'Chefes de Naipe', 'Grau', 'Naipe', 'Ativo'],
    'Orquestra 10º ano': ['Nome', 'Chefes de Naipe', 'Grau', 'Naipe', 'Ativo'],
    'Alunos': ['Nome', 'Chefes de Naipe', 'Grau', 'Naipe', 'Ativo'],
    'Chefes de Naipe': ['Nome', 'Chefes de Naipe', 'Grau', 'Naipe', 'Ativo'],
    'Repertório': ['Título', 'Compositor', 'Dificuldade', 'Duração', 'Estado', 'Notas', 'Orquestra'],
    'Avaliações': ['Nome Aluno', 'Naipe', 'Critério', 'Pontuação', 'Data', 'Observações'],
    'Avaliações CB': evalCbHeader,
    'Avaliações CB 2º Período': evalCbHeader,
    'Avaliações CB 3º Período': evalCbHeader,
    'Avaliações Secundário': evalSecHeader,
    'Avaliações Secundário 2º Período': evalSecHeader,
    'Avaliações Secundário 3º Período': evalSecHeader,
    'Critérios': ['Nome do Critério', 'Descrição', 'Peso'],
    'PlanosPalco': ['PlanosPalco_JSON'],
    'Concertos': ['Orquestra', 'Data', 'Hora Ensaio Geral', 'Hora Concerto', 'Local', 'Programa', 'Notas'],
    'Provas': provasHeader,
    'Provas 2º Período': provasHeader,
    'Provas 3º Período': provasHeader,
    'Planos de Aula': ['ID Plano', 'Orquestra', 'Data', 'Hora', 'Obra', 'Minuto', 'Atividade', 'Notas'],
    'Planos Semanais': ['ID Plano Semanal', 'Orquestra', 'Ano Letivo', 'Semana Inicio', 'Semana Fim', 'Titulo', 'Dia Semana', 'Data Ensaio', 'Horario', 'Local', 'Naipes', 'Obras', 'Observacoes Dia', 'Avisos Gerais', 'Notas Rodape']
  };
  if (customHeaders && customHeaders.length > 0) {
    sheet.appendRow(customHeaders);
  } else if (headers[name]) {
    sheet.appendRow(headers[name]);
  }
  return sheet;
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// Função opcional que pode ser executada diretamente no editor do Apps Script
// para criar imediatamente todas as abas de 1º, 2º e 3º Período.
function criarAbasPeriodos() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var nomes = [
    'Avaliações CB',
    'Avaliações CB 2º Período',
    'Avaliações CB 3º Período',
    'Avaliações Secundário',
    'Avaliações Secundário 2º Período',
    'Avaliações Secundário 3º Período',
    'Provas',
    'Provas 2º Período',
    'Provas 3º Período'
  ];
  nomes.forEach(function(nome) {
    if (!findSheet(ss, nome)) {
      initDefaultSheet(ss, nome);
    }
  });
}`;

// ─── Dados Iniciais da Orquestra (Modo Local) ──────────────────────────────────

export const INITIAL_LOCAL_DATA: Record<string, string[][]> = {
  Académica: [
    ['Nome', 'Chefes de Naipe', 'Grau', 'Naipe', 'Ativo'],
    ['Mariana Costa', 'Chefe', '5º Grau', 'Violino I', 'sim'],
    ['Tomás Fernandes', '', '4º Grau', 'Violino I', 'sim'],
    ['Leonor Gonçalves', '', '5º Grau', 'Violino I', 'sim'],
    ['Afonso Ramos', 'Chefe', '4º Grau', 'Violino II', 'sim'],
    ['Matilde Lopes', '', '3º Grau', 'Violino II', 'sim'],
    ['Rodrigo Martins', '', '3º Grau', 'Violino II', 'sim'],
    ['Francisca Neves', 'Chefe', '4º Grau', "Viola d'arco", 'sim'],
    ['Guilherme Silva', '', '3º Grau', "Viola d'arco", 'sim'],
    ['Alice Ferreira', 'Chefe', '5º Grau', 'Violoncelo', 'sim'],
    ['Duarte Carvalho', '', '4º Grau', 'Violoncelo', 'sim'],
    ['Simão Ribeiro', 'Chefe', '4º Grau', 'Contrabaixo', 'sim'],
    ['Diana Moreira', 'Chefe', '5º Grau', 'Flauta', 'sim'],
    ['Lourenço Pinto', 'Chefe', '4º Grau', 'Clarinete', 'sim'],
    ['Martim Castro', 'Chefe', '4º Grau', 'Trompete', 'sim'],
  ],
  Juvenil: [
    ['Nome', 'Chefes de Naipe', 'Grau', 'Naipe', 'Ativo'],
    ['Inês Costa', 'Chefe', '3º Grau', 'Violino I', 'sim'],
    ['Tiago Silva', '', '2º Grau', 'Violino I', 'sim'],
    ['Clara Marques', '', '2º Grau', 'Violino I', 'sim'],
    ['Lucas Pereira', 'Chefe', '2º Grau', 'Violino II', 'sim'],
    ['Eva Mendes', '', '1º Grau', 'Violino II', 'sim'],
    ['David Barbosa', '', '2º Grau', 'Violino II', 'sim'],
    ['Margarida Dias', 'Chefe', '2º Grau', "Viola d'arco", 'sim'],
    ['Bernardo Santos', '', '1º Grau', "Viola d'arco", 'sim'],
    ['Diogo Gomes', 'Chefe', '3º Grau', 'Violoncelo', 'sim'],
    ['Laura Pires', '', '2º Grau', 'Violoncelo', 'sim'],
    ['Gonçalo Pinto', 'Chefe', '2º Grau', 'Contrabaixo', 'sim'],
    ['Carolina Vale', 'Chefe', '3º Grau', 'Flauta', 'sim'],
    ['Pedro Nogueira', 'Chefe', '2º Grau', 'Oboé', 'sim'],
    ['Gabriel Fonseca', 'Chefe', '2º Grau', 'Percussão', 'sim'],
  ],
  Artave: [
    ['Nome', 'Chefes de Naipe', 'Grau', 'Naipe', 'Ativo'],
    ['Maria Santos', 'Chefe', '8º Grau', 'Violino I', 'sim'],
    ['João Ferreira', '', '7º Grau', 'Violino I', 'sim'],
    ['Ana Rodrigues', '', '8º Grau', 'Violino I', 'sim'],
    ['Miguel Soares', '', '7º Grau', 'Violino I', 'sim'],
    ['Pedro Oliveira', 'Chefe', '7º Grau', 'Violino II', 'sim'],
    ['Beatriz Martins', '', '6º Grau', 'Violino II', 'sim'],
    ['Rita Antunes', '', '7º Grau', 'Violino II', 'sim'],
    ['Carolina Sousa', 'Chefe', '8º Grau', "Viola d'arco", 'sim'],
    ['Gabriel Moreira', '', '7º Grau', "Viola d'arco", 'sim'],
    ['Teresa Machado', '', '6º Grau', "Viola d'arco", 'sim'],
    ['André Moreira', 'Chefe', '8º Grau', 'Violoncelo', 'sim'],
    ['Sofia Carvalho', '', '7º Grau', 'Violoncelo', 'sim'],
    ['Francisco Lima', '', '6º Grau', 'Violoncelo', 'sim'],
    ['Vasco Henriques', 'Chefe', '7º Grau', 'Contrabaixo', 'sim'],
    ['Bruno Coelho', '', '6º Grau', 'Contrabaixo', 'sim'],
    ['Marta Ribeiro', 'Chefe', '8º Grau', 'Flauta', 'sim'],
    ['Joana Fontes', '', '7º Grau', 'Flauta', 'sim'],
    ['Sofia Almeida', 'Chefe', '8º Grau', 'Oboé', 'sim'],
    ['Tiago Resende', '', '7º Grau', 'Oboé', 'sim'],
    ['Rui Carvalho', 'Chefe', '8º Grau', 'Clarinete', 'sim'],
    ['Gonçalo Faria', '', '7º Grau', 'Clarinete', 'sim'],
    ['Henrique Monteiro', 'Chefe', '7º Grau', 'Fagote', 'sim'],
    ['Daniel Tavares', 'Chefe', '7º Grau', 'Trompa', 'sim'],
    ['Manuel Cunha', '', '6º Grau', 'Trompa', 'sim'],
    ['Dinis Loureiro', 'Chefe', '8º Grau', 'Trompete', 'sim'],
    ['Vasco Ramos', '', '7º Grau', 'Trompete', 'sim'],
    ['Nuno Vasconcelos', 'Chefe', '7º Grau', 'Trombone', 'sim'],
    ['Rafael Figueiredo', 'Chefe', '6º Grau', 'Tuba', 'sim'],
    ['Miguel Teixeira', 'Chefe', '8º Grau', 'Percussão', 'sim'],
    ['Fábio Rocha', '', '7º Grau', 'Percussão', 'sim'],
  ],
  'Orquestra 10º ano': [
    ['Nome', 'Chefes de Naipe', 'Grau', 'Naipe', 'Ativo'],
    ['Rodrigo Carvalho', 'Chefe', '10º Grau', 'Violino I', 'sim'],
    ['Marta Ribeiro', '', '10º Grau', 'Violino I', 'sim'],
    ['Guilherme Santos', '', '10º Grau', 'Violino I', 'sim'],
    ['Leonor Costa', 'Chefe', '10º Grau', 'Violino II', 'sim'],
    ['Duarte Fernandes', '', '10º Grau', 'Violino II', 'sim'],
    ['Francisca Martins', 'Chefe', '10º Grau', "Viola d'arco", 'sim'],
    ['Tomás Silva', '', '10º Grau', "Viola d'arco", 'sim'],
    ['Beatriz Neves', 'Chefe', '10º Grau', 'Violoncelo', 'sim'],
    ['Simão Pereira', '', '10º Grau', 'Violoncelo', 'sim'],
    ['Afonso Lopes', 'Chefe', '10º Grau', 'Contrabaixo', 'sim'],
    ['Matilde Pinto', 'Chefe', '10º Grau', 'Flauta', 'sim'],
    ['Inês Castro', 'Chefe', '10º Grau', 'Clarinete', 'sim'],
    ['Tiago Moreira', 'Chefe', '10º Grau', 'Trompete', 'sim'],
  ],
  Alunos: [
    ['Nome', 'Chefes de Naipe', 'Grau', 'Naipe', 'Ativo'],
    ['Maria Santos', 'Chefe', '8º Grau', 'Violino I', 'sim'],
    ['João Ferreira', '', '7º Grau', 'Violino I', 'sim'],
    ['Ana Rodrigues', '', '8º Grau', 'Violino I', 'sim'],
    ['Pedro Oliveira', 'Chefe', '7º Grau', 'Violino II', 'sim'],
    ['Inês Costa', 'Chefe', '3º Grau', 'Violino II', 'sim'],
    ['Tiago Silva', '', '2º Grau', 'Violino II', 'sim'],
    ['Beatriz Martins', '', '6º Grau', "Viola d'arco", 'sim'],
    ['Lucas Pereira', 'Chefe', '2º Grau', "Viola d'arco", 'sim'],
    ['Carolina Sousa', 'Chefe', '8º Grau', 'Violoncelo', 'sim'],
    ['Diogo Gomes', 'Chefe', '3º Grau', 'Violoncelo', 'sim'],
    ['Gonçalo Pinto', 'Chefe', '2º Grau', 'Contrabaixo', 'sim'],
    ['Marta Ribeiro', 'Chefe', '8º Grau', 'Flauta', 'sim'],
    ['Sofia Almeida', 'Chefe', '8º Grau', 'Oboé', 'sim'],
    ['Rui Carvalho', 'Chefe', '8º Grau', 'Clarinete', 'sim'],
    ['André Moreira', 'Chefe', '8º Grau', 'Violoncelo', 'sim'],
    ['Miguel Teixeira', 'Chefe', '8º Grau', 'Percussão', 'sim'],
  ],
  'Chefes de Naipe': [
    ['Nome', 'Chefes de Naipe', 'Grau', 'Naipe', 'Ativo'],
    ['Maria Santos', 'Chefe', '8º Grau', 'Violino I', 'sim'],
    ['Pedro Oliveira', 'Chefe', '7º Grau', 'Violino II', 'sim'],
    ['Francisca Neves', 'Chefe', '4º Grau', "Viola d'arco", 'sim'],
    ['Carolina Sousa', 'Chefe', '8º Grau', 'Violoncelo', 'sim'],
    ['Gonçalo Pinto', 'Chefe', '2º Grau', 'Contrabaixo', 'sim'],
    ['Marta Ribeiro', 'Chefe', '8º Grau', 'Flauta', 'sim'],
    ['Sofia Almeida', 'Chefe', '8º Grau', 'Oboé', 'sim'],
    ['Rui Carvalho', 'Chefe', '8º Grau', 'Clarinete', 'sim'],
    ['Henrique Monteiro', 'Chefe', '7º Grau', 'Fagote', 'sim'],
    ['Daniel Tavares', 'Chefe', '7º Grau', 'Trompa', 'sim'],
    ['Dinis Loureiro', 'Chefe', '8º Grau', 'Trompete', 'sim'],
    ['Nuno Vasconcelos', 'Chefe', '7º Grau', 'Trombone', 'sim'],
    ['Rafael Figueiredo', 'Chefe', '6º Grau', 'Tuba', 'sim'],
    ['Miguel Teixeira', 'Chefe', '8º Grau', 'Percussão', 'sim'],
  ],
  Repertório: [
    ['Título', 'Compositor', 'Dificuldade', 'Duração', 'Estado', 'Notas', 'Orquestra'],
    ['Sinfonia nº 5 em Dó Menor', 'L. v. Beethoven', 'Difícil', '33 min', 'em ensaio', 'Foco no 1º andamento e transição para o 4º', 'Académica'],
    ['Eine kleine Nachtmusik (K. 525)', 'W. A. Mozart', 'Médio', '18 min', 'pronto', 'Apresentação no Concerto de Abertura', 'Juvenil'],
    ['Dança Húngara nº 5', 'J. Brahms', 'Médio', '3 min', 'em ensaio', 'Ajustar dinâmica dos violinos no compasso 32', 'Artave'],
    ['Suíte O Quebra-Nozes (Op. 71a)', 'P. I. Tchaikovsky', 'Difícil', '24 min', 'em ensaio', 'Dança das Flautas precisa de ensaio de naipes', 'Académica'],
    ['Marcha Radetzky', 'J. Strauss I', 'Fácil', '3 min', 'pronto', 'Encore para o concerto de encerramento', 'Todas'],
    ['As Quatro Estações - Primavera', 'A. Vivaldi', 'Médio', '10 min', 'arquivado', 'Executado no concerto de Primavera', 'Artave'],
  ],
  Concertos: [
    ['Orquestra', 'Data', 'Hora Ensaio Geral', 'Hora Concerto', 'Local', 'Programa', 'Notas'],
    [
      'Académica',
      '2026-11-28',
      '15:00',
      '21:30',
      'Theatro Circo de Braga',
      'L. v. Beethoven: Sinfonia nº 5 em Dó Menor\nP. I. Tchaikovsky: Suíte O Quebra-Nozes',
      'Fardamento formal. Chegada dos alunos às 14h30 para aquecimento e afinação.',
    ],
    [
      'Juvenil',
      '2026-12-12',
      '10:30',
      '17:00',
      'Auditório do Conservatório Bomfim',
      'W. A. Mozart: Eine kleine Nachtmusik (K. 525)\nJ. Strauss I: Marcha Radetzky',
      'Concerto de Natal da Orquestra Juvenil com presença dos encarregados de educação.',
    ],
    [
      'Artave',
      '2026-12-19',
      '16:00',
      '21:00',
      'Grande Auditório Europarque',
      'J. Brahms: Dança Húngara nº 5\nA. Vivaldi: As Quatro Estações (Primavera)',
      'Gravação ao vivo para transmissão digital.',
    ],
  ],
  'Planos de Aula': [
    ['ID Plano', 'Orquestra', 'Data', 'Hora', 'Obra', 'Minuto', 'Atividade', 'Notas'],
    [
      'plano-1',
      'Académica',
      '2026-10-03',
      '15:00 - 17:00',
      'Afinação e Aquecimento',
      '15',
      'Afinação por naipes (cordas e depois sopros), escalas em Ré Maior e arpejos conjuntos',
      'Atenção à postura dos primeiros violinos',
    ],
    [
      'plano-1',
      'Académica',
      '2026-10-03',
      '15:00 - 17:00',
      'Sinfonia nº 5 em Dó Menor',
      '50',
      'Trabalhar compassos 1 a 124 do 1º Andamento. Transições rítmicas e ataque f/p preciso',
      'Repetir entrada inicial até sincronismo total',
    ],
    [
      'plano-1',
      'Académica',
      '2026-10-03',
      '15:00 - 17:00',
      'Pausa / Intervalo',
      '10',
      'Descanso dos alunos e arejamento da sala',
      '',
    ],
    [
      'plano-1',
      'Académica',
      '2026-10-03',
      '15:00 - 17:00',
      'Suíte O Quebra-Nozes (Op. 71a)',
      '45',
      'Dança das Flautas e Marcha. Ajustar afinação entre flautas e cordas',
      'Ensaio tutti final',
    ],
    [
      'plano-2',
      'Juvenil',
      '2026-10-10',
      '10:00 - 12:00',
      'Aquecimento & Cordas Soltas',
      '15',
      'Exercícios de arco, sincronismo e ataque do grupo',
      'Chamar chefes de naipe para apoio aos 1ºs graus',
    ],
    [
      'plano-2',
      'Juvenil',
      '2026-10-10',
      '10:00 - 12:00',
      'Eine kleine Nachtmusik (K. 525)',
      '45',
      'Allegro inicial: compassos 1 a 50. Estudo lento de articulação staccato',
      'Verificar arcadas nos 2ºs violinos',
    ],
    [
      'plano-2',
      'Juvenil',
      '2026-10-10',
      '10:00 - 12:00',
      'Marcha Radetzky',
      '40',
      'Ritmo e dinâmica de palmas e percussão, compassos 1 a 64',
      'Garantir pulsação firme e ritmo alegre',
    ],
  ],
  Critérios: [
    ['Nome do Critério', 'Descrição', 'Peso'],
    ['Afinação', 'Precisão e estabilidade de afinação nas passagens melódicas', '1.5'],
    ['Precisão Rítmica', 'Respeito pelas figuras de tempo e sincronização com o naipe', '1.2'],
    ['Sonoridade e Dinâmica', 'Qualidade de som e respeito pelas dinâmicas (piano, forte)', '1.0'],
    ['Postura e Expressividade', 'Posicionamento do instrumento e comunicação musical', '1.0'],
    ['Assiduidade e Pontualidade', 'Presença nos ensaios e prontidão na estante', '0.8'],
  ],
  Avaliações: [
    ['Ordem', 'Nome Aluno', 'Grau', 'Naipe', 'Orquestra', 'Classificação', 'Observações'],
  ],
  'Avaliações CB': [
    ['Ordem', 'Nome Aluno', 'Grau', 'Naipe', 'Orquestra', 'Nível', 'Observações'],
  ],
  'Avaliações CB 2º Período': [
    ['Ordem', 'Nome Aluno', 'Grau', 'Naipe', 'Orquestra', 'Nível', 'Observações'],
  ],
  'Avaliações CB 3º Período': [
    ['Ordem', 'Nome Aluno', 'Grau', 'Naipe', 'Orquestra', 'Nível', 'Observações'],
  ],
  'Avaliações Secundário': [
    ['Ordem', 'Nome Aluno', 'Grau', 'Naipe', 'Orquestra', 'Classificação Final', 'Observações'],
  ],
  'Avaliações Secundário 2º Período': [
    ['Ordem', 'Nome Aluno', 'Grau', 'Naipe', 'Orquestra', 'Classificação Final', 'Observações'],
  ],
  'Avaliações Secundário 3º Período': [
    ['Ordem', 'Nome Aluno', 'Grau', 'Naipe', 'Orquestra', 'Classificação Final', 'Observações'],
  ],
  Provas: [
    ['Ordem', 'Nome Aluno', 'Naipe', 'Orquestra', 'Afinação', 'Precisão Rítmica', 'Tempo', 'Articulação', 'Dinâmicas', 'Fraseado', 'Timbre', 'Classificação final'],
  ],
  'Provas 2º Período': [
    ['Ordem', 'Nome Aluno', 'Naipe', 'Orquestra', 'Afinação', 'Precisão Rítmica', 'Tempo', 'Articulação', 'Dinâmicas', 'Fraseado', 'Timbre', 'Classificação final'],
  ],
  'Provas 3º Período': [
    ['Ordem', 'Nome Aluno', 'Naipe', 'Orquestra', 'Afinação', 'Precisão Rítmica', 'Tempo', 'Articulação', 'Dinâmicas', 'Fraseado', 'Timbre', 'Classificação final'],
  ],
  PlanosPalco: [
    ['PlanosPalco_JSON'],
    [
      JSON.stringify({
        id: 'demo-plan-1',
        name: 'Disposição Geral da Orquestra',
        date: '2026-09-17',
        data: {
          sections: [
            {
              naipe: 'Violinos I',
              stands: [
                {
                  number: 1,
                  seats: [
                    { place: 'A', studentId: 'student-2', studentName: 'Maria Santos' },
                    { place: 'B', studentId: 'student-3', studentName: 'João Ferreira' },
                  ],
                },
                {
                  number: 2,
                  seats: [
                    { place: 'A', studentId: 'student-4', studentName: 'Ana Rodrigues' },
                    { place: 'B', studentId: null, studentName: null },
                  ],
                },
              ],
            },
            {
              naipe: 'Violinos II',
              stands: [
                {
                  number: 1,
                  seats: [
                    { place: 'A', studentId: 'student-5', studentName: 'Pedro Oliveira' },
                    { place: 'B', studentId: 'student-6', studentName: 'Inês Costa' },
                  ],
                },
                {
                  number: 2,
                  seats: [
                    { place: 'A', studentId: 'student-7', studentName: 'Tiago Silva' },
                    { place: 'B', studentId: null, studentName: null },
                  ],
                },
              ],
            },
            {
              naipe: 'Violas',
              stands: [
                {
                  number: 1,
                  seats: [
                    { place: 'A', studentId: 'student-8', studentName: 'Beatriz Martins' },
                    { place: 'B', studentId: 'student-9', studentName: 'Lucas Pereira' },
                  ],
                },
              ],
            },
            {
              naipe: 'Violoncelos',
              stands: [
                {
                  number: 1,
                  seats: [
                    { place: 'A', studentId: 'student-10', studentName: 'Carolina Sousa' },
                    { place: 'B', studentId: 'student-11', studentName: 'Diogo Gomes' },
                  ],
                },
              ],
            },
            {
              naipe: 'Contrabaixos',
              stands: [
                {
                  number: 1,
                  seats: [
                    { place: 'A', studentId: 'student-12', studentName: 'Gonçalo Pinto' },
                    { place: 'B', studentId: null, studentName: null },
                  ],
                },
              ],
            },
            {
              naipe: 'Flautas',
              stands: [
                {
                  number: 1,
                  seats: [
                    { place: 'A', studentId: 'student-13', studentName: 'Marta Ribeiro' },
                    { place: 'B', studentId: null, studentName: null },
                  ],
                },
              ],
            },
            {
              naipe: 'Oboés',
              stands: [
                {
                  number: 1,
                  seats: [
                    { place: 'A', studentId: 'student-14', studentName: 'Sofia Almeida' },
                    { place: 'B', studentId: null, studentName: null },
                  ],
                },
              ],
            },
            {
              naipe: 'Clarinetes',
              stands: [
                {
                  number: 1,
                  seats: [
                    { place: 'A', studentId: 'student-15', studentName: 'Rui Carvalho' },
                    { place: 'B', studentId: null, studentName: null },
                  ],
                },
              ],
            },
            {
              naipe: 'Trompetes',
              stands: [
                {
                  number: 1,
                  seats: [
                    { place: 'A', studentId: 'student-16', studentName: 'André Moreira' },
                    { place: 'B', studentId: null, studentName: null },
                  ],
                },
              ],
            },
            {
              naipe: 'Percussão',
              stands: [
                {
                  number: 1,
                  seats: [
                    { place: 'A', studentId: 'student-17', studentName: 'Miguel Teixeira' },
                    { place: 'B', studentId: null, studentName: null },
                  ],
                },
              ],
            },
          ],
        },
      }),
    ],
  ],
};

function normalizeLocalTabKey(tabName: string): string {
  const direct = Object.keys(INITIAL_LOCAL_DATA).find(
    (k) => k.toLowerCase().trim() === tabName.toLowerCase().trim()
  );
  if (direct) return direct;
  if (/^(?:orquestra\s+)?artave$/i.test(tabName.trim())) {
    return 'Artave';
  }
  if (/^(?:orquestra\s+)?10[º°]?\s*ano$/i.test(tabName.trim())) {
    return 'Orquestra 10º ano';
  }
  return tabName;
}

function getLocalTab(tabName: string): string[][] {
  const normalizedKey = normalizeLocalTabKey(tabName);

  const key = `orchestra_db_${normalizedKey}`;
  const saved = safeStorage.getItem(key);
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length >= 1) {
        return parsed;
      }
    } catch {
      // fallback to initial
    }
  }
  const initial = INITIAL_LOCAL_DATA[normalizedKey] || INITIAL_LOCAL_DATA[tabName] || [];
  if (initial.length > 0) {
    safeStorage.setItem(key, JSON.stringify(initial));
  }
  return initial;
}

function setLocalTab(tabName: string, data: string[][]): void {
  const normalizedKey = normalizeLocalTabKey(tabName);
  const key = `orchestra_db_${normalizedKey}`;
  safeStorage.setItem(key, JSON.stringify(data));
}

function parseTabFromRange(range: string): string {
  const match = range.match(/^([^!]+)/);
  const raw = match ? match[1].trim() : range;
  return raw.replace(/^'+|'+$/g, '').trim();
}

// ─── Helpers Apps Script Web App ─────────────────────────────────────────────

async function callAppsScriptGet<T>(url: string, params: Record<string, string>): Promise<T> {
  const query = new URLSearchParams(params).toString();
  const sep = url.includes('?') ? '&' : '?';
  const res = await fetch(`${url}${sep}${query}`);
  if (!res.ok) throw new Error(`Erro de comunicação com o Google Apps Script (${res.status})`);
  return res.json() as Promise<T>;
}

async function callAppsScriptPost<T>(url: string, body: Record<string, unknown>): Promise<T> {
  // Envia text/plain para evitar CORS preflight OPTIONS request
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Erro ao escrever no Google Apps Script (${res.status})`);
  return res.json() as Promise<T>;
}

// ─── Helpers Google Sheets OAuth ─────────────────────────────────────────────

function authHeaders(): HeadersInit {
  const token = getAccessToken();
  if (!token) throw new Error('Sem token de acesso. Por favor faça login.');
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
}

async function handleResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    const msg = err?.error?.message || `Erro HTTP ${res.status}`;
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

// ─── Read ─────────────────────────────────────────────────────────────────────

export async function readRange(spreadsheetId: string, range: string): Promise<string[][]> {
  if (isAppsScript(spreadsheetId)) {
    const tabName = parseTabFromRange(range);
    const data = await callAppsScriptGet<{ values?: string[][] }>(spreadsheetId, { sheet: tabName });
    return data.values ?? [];
  }

  if (isLocalId(spreadsheetId)) {
    const tabName = parseTabFromRange(range);
    return getLocalTab(tabName);
  }

  const url = `${BASE_URL}/${spreadsheetId}/values/${encodeURIComponent(range)}`;
  const res = await fetch(url, { headers: authHeaders() });
  const data = await handleResponse<{ values?: string[][] }>(res);
  return data.values ?? [];
}

export async function batchReadRanges(
  spreadsheetId: string,
  ranges: string[]
): Promise<Record<string, string[][]>> {
  if (isAppsScript(spreadsheetId) || isLocalId(spreadsheetId)) {
    const result: Record<string, string[][]> = {};
    for (const r of ranges) {
      result[r] = await readRange(spreadsheetId, r);
    }
    return result;
  }

  const params = ranges.map((r) => `ranges=${encodeURIComponent(r)}`).join('&');
  const url = `${BASE_URL}/${spreadsheetId}/values:batchGet?${params}`;
  const res = await fetch(url, { headers: authHeaders() });
  const data = await handleResponse<{
    valueRanges: Array<{ range: string; values?: string[][] }>;
  }>(res);
  const result: Record<string, string[][]> = {};
  data.valueRanges.forEach((vr, i) => {
    result[ranges[i]] = vr.values ?? [];
  });
  return result;
}

// ─── Write ────────────────────────────────────────────────────────────────────

export async function updateRange(
  spreadsheetId: string,
  range: string,
  values: (string | number | boolean)[][]
): Promise<void> {
  if (isAppsScript(spreadsheetId)) {
    const tabName = parseTabFromRange(range);
    
    // rowIndex só deve ser definido quando for explicitamente a atualização de UMA única linha
    let rowIndex: number | undefined;
    if (values.length === 1) {
      const singleRowMatch = range.match(/[A-Z]+([0-9]+):[A-Z]+([0-9]+)/);
      if (singleRowMatch && singleRowMatch[1] === singleRowMatch[2]) {
        rowIndex = parseInt(singleRowMatch[1], 10);
      } else if (!range.includes(':')) {
        const match = range.match(/([0-9]+)/);
        if (match) rowIndex = parseInt(match[1], 10);
      }
    }

    await callAppsScriptPost(spreadsheetId, {
      action: 'update',
      sheet: tabName,
      range,
      rowIndex,
      values,
    });
    return;
  }

  if (isLocalId(spreadsheetId)) {
    const tabName = parseTabFromRange(range);
    const current = getLocalTab(tabName);
    const strValues = values.map((r) => r.map(String));

    const rowMatch = range.match(/([0-9]+)/);
    if (rowMatch && strValues.length === 1) {
      const rowIndex = parseInt(rowMatch[1], 10) - 1;
      if (rowIndex >= 0) {
        current[rowIndex] = strValues[0];
        setLocalTab(tabName, current);
        return;
      }
    }

    if (strValues.length > 0 && strValues[0].length > 0) {
      setLocalTab(tabName, strValues);
    }
    return;
  }

  const url = `${BASE_URL}/${spreadsheetId}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`;
  const res = await fetch(url, {
    method: 'PUT',
    headers: authHeaders(),
    body: JSON.stringify({ range, majorDimension: 'ROWS', values }),
  });
  await handleResponse<unknown>(res);
}

export async function appendRows(
  spreadsheetId: string,
  range: string,
  values: (string | number | boolean)[][]
): Promise<void> {
  if (isAppsScript(spreadsheetId)) {
    const tabName = parseTabFromRange(range);
    await callAppsScriptPost(spreadsheetId, {
      action: 'append',
      sheet: tabName,
      values,
    });
    return;
  }

  if (isLocalId(spreadsheetId)) {
    const tabName = parseTabFromRange(range);
    const current = getLocalTab(tabName);
    const strValues = values.map((r) => r.map(String));
    current.push(...strValues);
    setLocalTab(tabName, current);
    return;
  }

  const url = `${BASE_URL}/${spreadsheetId}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`;
  const res = await fetch(url, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ range, majorDimension: 'ROWS', values }),
  });
  await handleResponse<unknown>(res);
}

export async function deleteRow(
  spreadsheetId: string,
  sheetId: number,
  rowIndex: number,
  tabName?: string
): Promise<void> {
  const DEFAULT_TAB_MAP: Record<number, string> = {
    0: 'Académica',
    1: 'Juvenil',
    2: 'Artave',
    3: 'Repertório',
    4: 'Avaliações',
    5: 'Critérios',
    6: 'PlanosPalco',
    7: 'Concertos',
    8: 'Provas',
    14: 'Planos de Aula',
  };
  const targetTab = tabName || DEFAULT_TAB_MAP[sheetId] || 'Alunos';

  if (isAppsScript(spreadsheetId)) {
    await callAppsScriptPost(spreadsheetId, {
      action: 'delete',
      sheet: targetTab,
      rowIndex: rowIndex + 1, // 1-based
    });
    return;
  }

  if (isLocalId(spreadsheetId)) {
    const current = getLocalTab(targetTab);
    if (rowIndex >= 0 && rowIndex < current.length) {
      current.splice(rowIndex, 1);
      setLocalTab(targetTab, current);
    }
    return;
  }

  const url = `${BASE_URL}/${spreadsheetId}:batchUpdate`;
  const res = await fetch(url, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      requests: [
        {
          deleteDimension: {
            range: {
              sheetId,
              dimension: 'ROWS',
              startIndex: rowIndex,
              endIndex: rowIndex + 1,
            },
          },
        },
      ],
    }),
  });
  await handleResponse<unknown>(res);
}

export async function clearTab(spreadsheetId: string, tabName: string): Promise<void> {
  if (isAppsScript(spreadsheetId)) {
    await callAppsScriptPost(spreadsheetId, {
      action: 'clear',
      sheet: tabName,
    });
    return;
  }

  if (isLocalId(spreadsheetId)) {
    setLocalTab(tabName, []);
    return;
  }

  const url = `${BASE_URL}/${spreadsheetId}/values/'${encodeURIComponent(tabName)}'!A:Z:clear`;
  const res = await fetch(url, {
    method: 'POST',
    headers: authHeaders(),
  });
  await handleResponse<unknown>(res);
}

export async function getSpreadsheetMeta(spreadsheetId: string): Promise<{
  title: string;
  sheets: Array<{ properties: { sheetId: number; title: string } }>;
}> {
  const DEFAULT_SHEETS = [
    { properties: { sheetId: 0, title: 'Académica' } },
    { properties: { sheetId: 1, title: 'Juvenil' } },
    { properties: { sheetId: 2, title: 'Artave' } },
    { properties: { sheetId: 3, title: 'Alunos' } },
    { properties: { sheetId: 4, title: 'Chefes de Naipe' } },
    { properties: { sheetId: 5, title: 'Repertório' } },
    { properties: { sheetId: 6, title: 'Concertos' } },
    { properties: { sheetId: 7, title: 'Avaliações' } },
    { properties: { sheetId: 8, title: 'Critérios' } },
    { properties: { sheetId: 9, title: 'PlanosPalco' } },
    { properties: { sheetId: 10, title: 'Provas' } },
    { properties: { sheetId: 11, title: 'Orquestra 10º ano' } },
    { properties: { sheetId: 12, title: 'Avaliações CB' } },
    { properties: { sheetId: 13, title: 'Avaliações Secundário' } },
    { properties: { sheetId: 14, title: 'Planos de Aula' } },
    { properties: { sheetId: 15, title: 'Planos Semanais' } },
    { properties: { sheetId: 16, title: 'Avaliações CB 2º Período' } },
    { properties: { sheetId: 17, title: 'Avaliações CB 3º Período' } },
    { properties: { sheetId: 18, title: 'Avaliações Secundário 2º Período' } },
    { properties: { sheetId: 19, title: 'Avaliações Secundário 3º Período' } },
    { properties: { sheetId: 20, title: 'Provas 2º Período' } },
    { properties: { sheetId: 21, title: 'Provas 3º Período' } },
  ];

  if (isAppsScript(spreadsheetId)) {
    try {
      const data = await callAppsScriptGet<{
        title?: string;
        sheets?: Array<{ properties: { sheetId: number; title: string } }>;
      }>(spreadsheetId, { action: 'getMeta' });

      let sheets = data.sheets;
      // Suporte para versões do script que retornam diretamente o mapa com as abas { "Académica": [...], "Juvenil": [...], "Artave": [...] }
      if ((!sheets || sheets.length === 0) && typeof data === 'object' && data !== null && !Array.isArray(data)) {
        const keys = Object.keys(data).filter((k) => k !== 'title' && k !== 'error');
        if (keys.length > 0) {
          sheets = keys.map((title, idx) => ({ properties: { sheetId: idx, title } }));
        }
      }

      return {
        title: data.title || 'Google Sheets (Drive)',
        sheets: sheets && sheets.length > 0 ? sheets : DEFAULT_SHEETS,
      };
    } catch {
      return {
        title: 'Google Sheets (Drive Conectado)',
        sheets: DEFAULT_SHEETS,
      };
    }
  }

  if (isLocalId(spreadsheetId)) {
    return {
      title: 'Orquestras Bomfim (Base de Dados Local)',
      sheets: DEFAULT_SHEETS,
    };
  }

  const url = `${BASE_URL}/${spreadsheetId}?fields=properties.title,sheets.properties`;
  const res = await fetch(url, { headers: authHeaders() });
  return handleResponse(res);
}

export async function ensureSheetExists(
  spreadsheetId: string,
  sheets: Array<{ properties: { sheetId: number; title: string } }> | undefined,
  tabName: string,
  initialHeader?: string[]
): Promise<void> {
  if (isLocalId(spreadsheetId)) return;

  const sheetList = sheets || [];
  const exists = sheetList.some((s) => s.properties.title.trim().toLowerCase() === tabName.trim().toLowerCase());
  if (exists) return;

  if (isAppsScript(spreadsheetId)) {
    try {
      await callAppsScriptPost(spreadsheetId, {
        action: 'ensureSheet',
        sheet: tabName,
        headers: initialHeader,
      });
    } catch {
      // Ignora erro caso o script ainda não suporte ensureSheet
    }
    return;
  }

  const url = `${BASE_URL}/${spreadsheetId}:batchUpdate`;
  const res = await fetch(url, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      requests: [{ addSheet: { properties: { title: tabName } } }],
    }),
  });
  await handleResponse<unknown>(res);

  if (initialHeader && initialHeader.length > 0) {
    try {
      const endCol = String.fromCharCode(64 + Math.min(26, initialHeader.length));
      await updateRange(spreadsheetId, `'${tabName}'!A1:${endCol}1`, [initialHeader]);
    } catch {
      // Ignora falha de escrita de cabeçalho inicial
    }
  }
}

export function extractSpreadsheetId(urlOrId: string): string {
  if (isAppsScript(urlOrId)) return urlOrId.trim();
  if (isLocalId(urlOrId)) return LOCAL_STORAGE_ID;
  const match = urlOrId.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (match) return match[1];
  return urlOrId.trim();
}
