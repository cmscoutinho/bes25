/**
 * Simulador T-SQL da prova (subconjunto do Microsoft SQL Server).
 * Roda no navegador e no Node, sem dependências. Cada execução usa uma cópia do banco do cenário.
 * Mensagens no estilo do SQL Server em português. Não é o SQL Server.
 *
 * SUPORTA: CREATE/ALTER/DROP TABLE (PK, FK com CASCADE/SET NULL, UNIQUE, CHECK, DEFAULT, IDENTITY), #temporárias,
 *   variáveis de tabela, SELECT (JOINs, GROUP BY/HAVING, DISTINCT, TOP, UNION/EXCEPT/INTERSECT, subconsultas
 *   correlacionadas, tabelas derivadas, OFFSET/FETCH, SELECT INTO), INSERT/UPDATE/DELETE (inclusive com FROM/JOIN),
 *   procedures (parâmetros com padrão e OUTPUT, RETURN), triggers AFTER/FOR/INSTEAD OF com INSERTED/DELETED e
 *   UPDATE(col), funções escalares e de tabela em linha, views, transações (BEGIN TRAN/COMMIT/ROLLBACK, ROLLBACK no
 *   trigger com erro 3609), TRY/CATCH, RAISERROR, THROW, IF/WHILE/BREAK/CONTINUE, cursores, EXEC dinâmico,
 *   sp_help/sp_helptext e cerca de 90 funções (datas, FORMAT, CONVERT com estilos, texto, matemáticas, nulos).
 *   Tipos e regras de conversão, precisão de DECIMAL, divisão inteira, NULL em agregações e lógica de 3 valores
 *   seguem o SQL Server.
 * NÃO SUPORTA (avisa "Recurso não suportado"): CTE (WITH), funções de janela (OVER), APPLY, MERGE, OUTPUT,
 *   SAVE TRANSACTION, PIVOT, colunas calculadas, triggers de DDL, XML/JSON.
 * DIFERENÇAS CONHECIDAS: idioma fixo em português (datas 'dd/mm/aaaa'; 'aaaa-mm-dd' é sempre ISO), recursão direta
 *   de triggers desligada (padrão do SQL Server), ordem das linhas sem ORDER BY pode diferir, sem índices nem
 *   bloqueios, sem compilação antecipada de nomes dentro de procedures.
 */
(function (raiz) {
  'use strict';

  // =====================================================================
  //  ERROS
  // =====================================================================
  // escopo: 'stmt' = encerra só a instrução; 'lote' = anula o lote; fatal = interrompe tudo (limites).
  class ErroSQL extends Error {
    constructor(num, msg, escopo, extra) {
      super(msg);
      this.num = num; this.nivel = 16; this.estado = 1; this.escopo = escopo || 'stmt';
      Object.assign(this, extra || {});
    }
  }
  const erro = (num, msg, escopo, extra) => new ErroSQL(num, msg, escopo, extra);
  const naoSuportado = (o, linha) => erro(0, 'Recurso não suportado pelo simulador da prova: ' + o + '. No SQL Server ele existe, mas aqui não pode ser testado.', 'lote', { linha });

  // =====================================================================
  //  TIPOS E VALORES   valor = { t: tipo, v } | null (NULL)
  // =====================================================================
  const INTS = { tinyint: [0, 255, 3], smallint: [-32768, 32767, 5], int: [-2147483648, 2147483647, 10], bigint: [-9223372036854775808, 9223372036854775807, 19], bit: [0, 1, 1] };
  const RANK = { datetime2: 20, datetime: 19, date: 17, time: 16, float: 15, decimal: 13, money: 12, bigint: 11, int: 10, smallint: 9, tinyint: 8, bit: 7, nvarchar: 4, nchar: 3.5, varchar: 3, char: 2 };
  const ALIAS_TIPO = { integer: 'int', numeric: 'decimal', dec: 'decimal', smallmoney: 'money', real: 'float', smalldatetime: 'datetime', text: 'varchar', ntext: 'nvarchar', character: 'char', sysname: 'nvarchar', datetimeoffset: 'datetime2', uniqueidentifier: 'varchar' };
  const TIPOS_OK = new Set(Object.keys(RANK));

  const T_INT = { b: 'int' }, T_BIG = { b: 'bigint' }, T_BIT = { b: 'bit' }, T_DT = { b: 'datetime' }, T_DATA = { b: 'date' }, T_FLOAT = { b: 'float' }, T_DT2 = { b: 'datetime2' }, T_HORA = { b: 'time' };
  const tVar = n => ({ b: 'varchar', n });
  const tNVar = n => ({ b: 'nvarchar', n });
  const tDec = (p, s) => ({ b: 'decimal', p, s });
  const V = (t, v) => ({ t, v });
  const ehInt = t => t.b in INTS;
  const ehNum = t => ehInt(t) || t.b === 'decimal' || t.b === 'money' || t.b === 'float';
  const ehStr = t => t.b === 'varchar' || t.b === 'nvarchar' || t.b === 'char' || t.b === 'nchar';
  const ehData = t => t.b === 'date' || t.b === 'datetime' || t.b === 'datetime2';
  const ps = t => ehInt(t) ? [INTS[t.b][2], 0] : t.b === 'decimal' ? [t.p, t.s] : t.b === 'money' ? [19, 4] : null;
  const nomeTipoMsg = t => t.b === 'decimal' ? 'numeric' : t.b;
  function textoTipo(t) {
    if (ehStr(t)) return t.b + '(' + (t.n === -1 ? 'max' : t.n) + ')';
    if (t.b === 'decimal') return 'decimal(' + t.p + ',' + t.s + ')';
    return t.b;
  }
  const maior = (a, b) => (RANK[a.b] >= RANK[b.b] ? a : b);

  function normalizarTipo(nome, a, b, linha) {
    let n = nome.toLowerCase();
    n = ALIAS_TIPO[n] || n;
    if (!TIPOS_OK.has(n)) throw erro(2715, 'Não é possível localizar o tipo de dados ' + nome + '.', 'lote', { linha });
    if (n === 'decimal') {
      const p = a === undefined ? 18 : a, s = b === undefined ? 0 : b;
      if (p < 1 || p > 38 || s > p) throw erro(2750, 'A precisão ou a escala especificada para o tipo decimal é inválida.', 'lote', { linha });
      return tDec(p, s);
    }
    if (n === 'varchar' || n === 'nvarchar' || n === 'char' || n === 'nchar') return { b: n, n: a };   // n indefinido = padrão do contexto
    return { b: n };
  }
  const comTamanho = (t, padrao) => (ehStr(t) && t.n === undefined ? Object.assign({}, t, { n: padrao }) : t);

  // ---------- números ----------
  function arred(x, s) {
    if (!isFinite(x)) return x;
    const f = Math.pow(10, s);
    const y = Number((Math.abs(x) * f).toPrecision(15));
    return (Math.sign(x) * Math.round(y)) / f || 0;
  }
  const trunca = (x, s) => { const f = Math.pow(10, s); return (Math.sign(x) * Math.floor(Number((Math.abs(x) * f).toPrecision(15)))) / f || 0; };
  const fmtDec = (v, s) => (v || 0).toFixed(s);
  function fmtFloat6(v) {
    if (v === 0) return '0';
    const e = Math.floor(Math.log10(Math.abs(v)));
    if (e < -4 || e >= 6) {
      const [m, ex] = v.toExponential(5).split('e');
      const mm = m.replace(/\.?0+$/, '');
      const n = Number(ex);
      return mm + 'e' + (n < 0 ? '-' : '+') + String(Math.abs(n)).padStart(3, '0');
    }
    return String(Number(v.toPrecision(6)));
  }
  const fmtFloat = v => String(Number(v.toPrecision(15)));

  // ---------- datas: milissegundos "ingênuos" (UTC usado só como relógio de parede) ----------
  const DIA = 86400000;
  const dtMs = (y, m, d, h, mi, s, ms) => Date.UTC(y, m - 1, d, h || 0, mi || 0, s || 0, ms || 0);
  function partes(ms) {
    const d = new Date(ms);
    return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds(), ms: d.getUTCMilliseconds(), dw: d.getUTCDay() };
  }
  const diasNoMes = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  const p2 = n => String(n).padStart(2, '0'), p3 = n => String(n).padStart(3, '0'), p4 = n => String(n).padStart(4, '0');
  const MES_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MES_PT = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
  const DIA_PT = ['Domingo', 'Segunda-Feira', 'Terça-Feira', 'Quarta-Feira', 'Quinta-Feira', 'Sexta-Feira', 'Sábado'];
  const isoData = ms => { const p = partes(ms); return p4(p.y) + '-' + p2(p.m) + '-' + p2(p.d); };
  const isoHora = ms => { const p = partes(ms); return p2(p.h) + ':' + p2(p.mi) + ':' + p2(p.s); };
  const msDoDia = ms => ((ms % DIA) + DIA) % DIA;
  const soData = ms => ms - msDoDia(ms);
  const BASE_1900 = dtMs(1900, 1, 1);

  function estilo0(ms) {
    const p = partes(ms);
    const h12 = p.h % 12 === 0 ? 12 : p.h % 12;
    return MES_EN[p.m - 1] + ' ' + String(p.d).padStart(2, ' ') + ' ' + p.y + ' ' + String(h12).padStart(2, ' ') + ':' + p2(p.mi) + (p.h < 12 ? 'AM' : 'PM');
  }
  function dataComEstilo(ms, estilo, tipoOrigem) {
    const p = partes(ms), yy = p2(p.y % 100), Y = p4(p.y), M = p2(p.m), D = p2(p.d);
    switch (estilo) {
      case 0: case 100: return estilo0(ms);
      case 1: return M + '/' + D + '/' + yy; case 101: return M + '/' + D + '/' + Y;
      case 2: return yy + '.' + M + '.' + D; case 102: return Y + '.' + M + '.' + D;
      case 3: return D + '/' + M + '/' + yy; case 103: return D + '/' + M + '/' + Y;
      case 4: return D + '.' + M + '.' + yy; case 104: return D + '.' + M + '.' + Y;
      case 5: return D + '-' + M + '-' + yy; case 105: return D + '-' + M + '-' + Y;
      case 6: return D + ' ' + MES_EN[p.m - 1] + ' ' + yy; case 106: return D + ' ' + MES_EN[p.m - 1] + ' ' + Y;
      case 7: return MES_EN[p.m - 1] + ' ' + D + ', ' + yy; case 107: return MES_EN[p.m - 1] + ' ' + D + ', ' + Y;
      case 8: case 108: case 24: return isoHora(ms);
      case 10: return M + '-' + D + '-' + yy; case 110: return M + '-' + D + '-' + Y;
      case 11: return yy + '/' + M + '/' + D; case 111: return Y + '/' + M + '/' + D;
      case 12: return yy + M + D; case 112: return Y + M + D;
      case 20: case 120: return isoData(ms) + ' ' + isoHora(ms);
      case 21: case 121: case 25: return isoData(ms) + ' ' + isoHora(ms) + '.' + p3(p.ms);
      case 23: return isoData(ms);
      case 126: case 127: return isoData(ms) + 'T' + isoHora(ms) + (p.ms ? '.' + p3(p.ms) : '');
      default: throw erro(281, estilo + ' não é um número de estilo válido ao converter de ' + tipoOrigem + ' em uma cadeia de caracteres.');
    }
  }

  /** Lê datas em texto: AAAA-MM-DD [hh:mi[:ss[.mmm]]], AAAAMMDD, DD/MM/AAAA (idioma português), hh:mi[:ss]. */
  function lerData(txt, estilo) {
    const s = String(txt).trim();
    let m, y, mo, d, h = 0, mi = 0, se = 0, ms = 0, soHora = false;
    const hora = (a, b, c, f) => { h = +a; mi = +b; se = c ? +c : 0; ms = f ? Math.round(Number('0.' + f) * 1000) : 0; };
    if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,7}))?)?)?$/.exec(s))) { y = +m[1]; mo = +m[2]; d = +m[3]; if (m[4]) hora(m[4], m[5], m[6], m[7]); }
    else if ((m = /^(\d{4})(\d{2})(\d{2})(?: (\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,7}))?)?)?$/.exec(s))) { y = +m[1]; mo = +m[2]; d = +m[3]; if (m[4]) hora(m[4], m[5], m[6], m[7]); }
    else if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?: (\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,7}))?)?)?$/.exec(s))) {
      const mdy = estilo === 101 || estilo === 1 || estilo === 110 || estilo === 10;
      d = +(mdy ? m[2] : m[1]); mo = +(mdy ? m[1] : m[2]); y = +m[3]; if (y < 100) y += y < 50 ? 2000 : 1900;
      if (m[4]) hora(m[4], m[5], m[6], m[7]);
    }
    else if ((m = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,7}))?)?$/.exec(s))) { y = 1900; mo = 1; d = 1; soHora = true; hora(m[1], m[2], m[3], m[4]); }
    else return null;
    if (mo < 1 || mo > 12 || d < 1 || d > diasNoMes(y, mo) || h > 23 || mi > 59 || se > 59 || y < 1) return null;
    return { ms: dtMs(y, mo, d, h, mi, se, ms), soHora };
  }

  // ---------- conversões ----------
  function paraTexto(x, estilo) {
    const t = x.t, v = x.v;
    if (ehStr(t)) return v;
    if (ehInt(t)) return String(v);
    if (t.b === 'decimal') return fmtDec(v, t.s);
    if (t.b === 'money') return estilo === 1 ? fmtDec(v, 2).replace(/\B(?=(\d{3})+(?!\d))/g, ',') : estilo === 2 ? fmtDec(v, 4) : fmtDec(v, 2);
    if (t.b === 'float') return estilo === 3 ? String(v) : estilo === 1 ? v.toExponential(7).replace(/e([+-])(\d)$/, 'e$10$2') : estilo === 2 ? v.toExponential(15) : fmtFloat6(v);
    if (t.b === 'date') return estilo === undefined ? isoData(v) : dataComEstilo(v, estilo, 'date');
    if (t.b === 'datetime') return dataComEstilo(v, estilo === undefined ? 0 : estilo, 'datetime');
    if (t.b === 'datetime2') return estilo === undefined ? isoData(v) + ' ' + isoHora(v) + '.' + p3(partes(v).ms) + '0000' : dataComEstilo(v, estilo, 'datetime2');
    if (t.b === 'time') return estilo === undefined || estilo === 0 ? isoHora(v) + '.' + p3(partes(v).ms) + '0000' : dataComEstilo(v, estilo, 'time');
    return String(v);
  }
  function paraGrade(x) {
    if (x === null) return null;
    const t = x.t;
    if (t.b === 'money') return fmtDec(x.v, 4);
    if (t.b === 'float') return fmtFloat(x.v);
    if (t.b === 'datetime') return isoData(x.v) + ' ' + isoHora(x.v) + '.' + p3(partes(x.v).ms);
    return paraTexto(x);
  }

  function intDeTexto(s) { const u = s.trim(); return /^[+-]?\d+$/.test(u) ? parseInt(u, 10) : null; }
  function numDeTexto(s) { const u = s.trim(); return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(u) ? Number(u) : null; }

  /** Converte x para o tipo t (CAST/CONVERT/atribuição implícita). Lança os erros de conversão do SQL Server. */
  function conv(x, t, estilo) {
    if (x === null) return null;
    const f = x.t, b = t.b;
    if (ehStr(t)) {
      let s;
      if (ehStr(f)) s = x.v;
      else {
        s = paraTexto(x, estilo);
        if (t.n > 0 && s.length > t.n && ehNum(f)) {
          if (ehInt(f)) return V(t, '*');
          throw erro(8115, 'Erro de estouro aritmético ao converter ' + nomeTipoMsg(f) + ' no tipo de dados ' + b + '.', 'stmt');
        }
      }
      return V(t, t.n > 0 && s.length > t.n ? s.slice(0, t.n) : s);
    }
    if (b in INTS) {
      let n;
      if (ehNum(f)) n = ehInt(f) ? x.v : Math.trunc(x.v);
      else if (ehStr(f)) {
        n = intDeTexto(x.v);
        if (n === null && b === 'bit') { const u = x.v.trim().toUpperCase(); if (u === 'TRUE') n = 1; else if (u === 'FALSE') n = 0; }
        if (n === null) {
          const d = numDeTexto(x.v);
          if (d !== null && b !== 'bit') throw erro(245, "Falha ao converter o valor " + f.b + " '" + x.v + "' para o tipo de dados " + b + '.', 'lote');
          throw erro(245, "Falha ao converter o valor " + f.b + " '" + x.v + "' para o tipo de dados " + b + '.', 'lote');
        }
      } else if (f.b === 'datetime') n = Math.floor((x.v - BASE_1900) / DIA);
      else throw erro(529, 'Não é permitida a conversão explícita do tipo de dados ' + f.b + ' para ' + b + '.', 'lote');
      if (b === 'bit') n = n ? 1 : 0;
      const [mn, mx] = INTS[b];
      if (n < mn || n > mx) throw erro(8115, 'Erro de estouro aritmético ao converter ' + (ehStr(f) ? 'expression' : nomeTipoMsg(f)) + ' no tipo de dados ' + b + '.', 'stmt');
      return V(t, n);
    }
    if (b === 'decimal' || b === 'money') {
      let n;
      if (ehNum(f)) n = x.v;
      else if (ehStr(f)) { n = numDeTexto(x.v); if (n === null) throw erro(8114, 'Erro ao converter tipo de dados ' + f.b + ' em ' + (b === 'money' ? 'money' : 'numeric') + '.', 'lote'); }
      else throw erro(529, 'Não é permitida a conversão explícita do tipo de dados ' + f.b + ' para ' + nomeTipoMsg(t) + '.', 'lote');
      const [p, s] = ps(t);
      n = arred(n, s);
      if (Math.abs(n) >= Math.pow(10, p - s)) throw erro(8115, 'Erro de estouro aritmético ao converter ' + (ehStr(f) ? 'varchar' : nomeTipoMsg(f)) + ' no tipo de dados numeric.', 'stmt');
      return V(t, n);
    }
    if (b === 'float') {
      if (ehNum(f)) return V(t, x.v);
      if (ehStr(f)) { const u = x.v.trim(); if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(u)) throw erro(8114, 'Erro ao converter tipo de dados ' + f.b + ' em float.', 'lote'); return V(t, Number(u)); }
      if (f.b === 'datetime') return V(t, (x.v - BASE_1900) / DIA);
      throw erro(529, 'Não é permitida a conversão explícita do tipo de dados ' + f.b + ' para float.', 'lote');
    }
    if (ehData(t)) {
      let ms;
      if (ehData(f)) ms = x.v;
      else if (f.b === 'time') { if (b === 'date') throw erro(529, 'Não é permitida a conversão explícita do tipo de dados time para date.', 'lote'); ms = BASE_1900 + x.v; }
      else if (ehStr(f)) { const r = lerData(x.v, estilo); if (!r) throw erro(241, 'Falha na conversão da data e/ou hora da cadeia de caracteres.', 'lote'); ms = r.ms; }
      else if (ehNum(f) && b === 'datetime') ms = BASE_1900 + Math.round(x.v * DIA);
      else throw erro(529, 'Não é permitida a conversão explícita do tipo de dados ' + f.b + ' para ' + b + '.', 'lote');
      if (b === 'date') ms = soData(ms);
      return V(t, ms);
    }
    if (b === 'time') {
      if (f.b === 'time') return x;
      if (ehData(f)) { if (f.b === 'date') throw erro(529, 'Não é permitida a conversão explícita do tipo de dados date para time.', 'lote'); return V(t, msDoDia(x.v)); }
      if (ehStr(f)) { const r = lerData(x.v, estilo); if (!r) throw erro(241, 'Falha na conversão da data e/ou hora da cadeia de caracteres.', 'lote'); return V(t, msDoDia(r.ms)); }
      throw erro(529, 'Não é permitida a conversão explícita do tipo de dados ' + f.b + ' para time.', 'lote');
    }
    throw erro(529, 'Conversão não suportada.', 'lote');
  }

  // ---------- comparação (ordenação CI_AS: ignora maiúsculas/minúsculas e espaços à direita) ----------
  const COLL = typeof Intl !== 'undefined' ? new Intl.Collator('pt-BR', { sensitivity: 'accent' }) : null;
  function cmpStr(a, b) {
    const x = a.replace(/ +$/, ''), y = b.replace(/ +$/, '');
    if (COLL) return COLL.compare(x, y);
    const u = x.toUpperCase(), w = y.toUpperCase();
    return u < w ? -1 : u > w ? 1 : 0;
  }
  /** Compara dois valores com as conversões implícitas do SQL Server. null = desconhecido. */
  function cmp(a, b) {
    if (a === null || b === null) return null;
    let ta = a.t, tb = b.t;
    if (ehStr(ta) && ehStr(tb)) return cmpStr(a.v, b.v);
    if (ehStr(ta)) { a = conv(a, tb); ta = tb; }
    else if (ehStr(tb)) { b = conv(b, ta); tb = ta; }
    if ((ehData(ta) || ta.b === 'time') !== (ehData(tb) || tb.b === 'time')) {
      const alvo = ehData(ta) || ta.b === 'time' ? ta : tb;
      if (alvo.b !== 'datetime') throw erro(206, 'Conflito de tipo de operando: ' + ta.b + ' é incompatível com ' + tb.b, 'lote');
      if (!ehData(ta)) a = conv(a, alvo); else b = conv(b, alvo);
    }
    return a.v < b.v ? -1 : a.v > b.v ? 1 : 0;
  }
  /** Chave para agrupar/DISTINCT/chaves primárias (NULLs iguais entre si). */
  function chave(x) {
    if (x === null) return '\u0000N';
    if (ehStr(x.t)) return 'S' + x.v.replace(/ +$/, '').toLocaleUpperCase('pt-BR').normalize('NFC');
    if (ehNum(x.t)) return 'n' + x.v;
    return 'd' + x.v;
  }

  // ---------- aritmética ----------
  function ajustaPS(p, s) {
    if (p <= 38) return [p, s];
    const inteira = p - s;
    if (inteira < 32) return [38, Math.min(s, 38 - inteira)];
    return [38, Math.min(s, 6)];
  }
  function aritm(op, a, b) {
    if (a === null || b === null) return null;
    let ta = a.t, tb = b.t;
    if (op === '+' && ehStr(ta) && ehStr(tb)) {
      const nn = (ta.n === -1 || tb.n === -1) ? -1 : Math.min(8000, (ta.n || a.v.length) + (tb.n || b.v.length));
      return V({ b: ta.b === 'nvarchar' || tb.b === 'nvarchar' ? 'nvarchar' : 'varchar', n: nn }, a.v + b.v);
    }
    if (ehData(ta) || ehData(tb) || ta.b === 'time' || tb.b === 'time') {
      const dta = ehData(ta) || ta.b === 'time';
      const d = dta ? a : b, o = dta ? b : a;
      if (d.t.b !== 'datetime' || (op !== '+' && op !== '-') || (!dta && op === '-')) throw erro(206, 'Conflito de tipo de operando: ' + ta.b + ' é incompatível com ' + tb.b, 'lote');
      let dias;
      if (ehData(o.t) || ehStr(o.t) || o.t.b === 'time') dias = (conv(o, T_DT).v - BASE_1900) / DIA;
      else dias = conv(o, T_FLOAT).v;
      return V(T_DT, d.v + Math.round((op === '+' ? dias : -dias) * DIA));
    }
    if (ehStr(ta)) { a = conv(a, tb.b === 'decimal' || tb.b === 'money' ? tDec(38, 10) : tb); ta = a.t; }
    if (ehStr(tb)) { b = conv(b, ta.b === 'decimal' || ta.b === 'money' ? tDec(38, 10) : ta); tb = b.t; }
    if (ehStr(ta) || ehStr(tb)) throw erro(8117, 'O tipo de dados de operando é inválido para o operador ' + op + '.', 'lote');
    const x = a.v, y = b.v;
    if ((op === '/' || op === '%') && y === 0) throw erro(8134, 'Erro de divisão por zero encontrado.', 'stmt');
    if (ta.b === 'float' || tb.b === 'float') {
      const r = op === '+' ? x + y : op === '-' ? x - y : op === '*' ? x * y : op === '/' ? x / y : x % y;
      return V(T_FLOAT, r);
    }
    if (ehInt(ta) && ehInt(tb)) {
      const t = RANK[ta.b] >= RANK[tb.b] ? ta : tb;
      const tt = t.b === 'bit' || t.b === 'tinyint' || t.b === 'smallint' ? T_INT : t;
      const r = op === '+' ? x + y : op === '-' ? x - y : op === '*' ? x * y : op === '/' ? Math.trunc(x / y) : x % y;
      const [mn, mx] = INTS[tt.b];
      if (r < mn || r > mx) throw erro(8115, 'Erro de estouro aritmético ao converter expression no tipo de dados ' + tt.b + '.', 'stmt');
      return V(tt, r);
    }
    const [p1, s1] = ps(ta), [p2, s2] = ps(tb);
    let p, s;
    if (op === '+' || op === '-') { s = Math.max(s1, s2); p = Math.max(p1 - s1, p2 - s2) + s + 1; }
    else if (op === '*') { p = p1 + p2 + 1; s = s1 + s2; }
    else if (op === '/') { s = Math.max(6, s1 + p2 + 1); p = p1 - s1 + s2 + s; }
    else { s = Math.max(s1, s2); p = Math.min(p1 - s1, p2 - s2) + s; }
    [p, s] = ajustaPS(p, s);
    const r = op === '+' ? x + y : op === '-' ? x - y : op === '*' ? x * y : op === '/' ? x / y : x % y;
    return V(tDec(p, s), arred(r, s));
  }

  // =====================================================================
  //  LÉXICO
  // =====================================================================
  function lexar(texto, origem, linhaBase) {
    const toks = [];
    let i = 0, linha = linhaBase || 1;
    const n = texto.length;
    const push = (k, v, pos, extra) => toks.push(Object.assign({ k, v, linha, origem, pos }, extra || {}));
    while (i < n) {
      const c = texto[i];
      if (c === '\n') { linha++; i++; continue; }
      if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === ' ') { i++; continue; }
      if (c === '-' && texto[i + 1] === '-') { while (i < n && texto[i] !== '\n') i++; continue; }
      if (c === '/' && texto[i + 1] === '*') {
        let prof = 1; const l0 = linha; i += 2;
        while (i < n && prof) {
          if (texto[i] === '/' && texto[i + 1] === '*') { prof++; i += 2; }
          else if (texto[i] === '*' && texto[i + 1] === '/') { prof--; i += 2; }
          else { if (texto[i] === '\n') linha++; i++; }
        }
        if (prof) throw erro(113, "Marca de fim de comentário '*/' ausente.", 'lote', { linha: l0, origem });
        continue;
      }
      if (c === "'" || ((c === 'N' || c === 'n') && texto[i + 1] === "'")) {
        const nPref = c !== "'", l0 = linha, p0 = i;
        let j = i + (nPref ? 2 : 1), s = '';
        for (;;) {
          if (j >= n) throw erro(105, "Aspas não fechadas após a cadeia de caracteres '" + s.slice(0, 50) + "'.", 'lote', { linha: l0, origem });
          const ch = texto[j];
          if (ch === "'") { if (texto[j + 1] === "'") { s += "'"; j += 2; continue; } j++; break; }
          if (ch === '\n') linha++;
          s += ch; j++;
        }
        toks.push({ k: 'str', v: s, nchar: nPref, linha: l0, origem, pos: p0 });
        i = j; continue;
      }
      if (c === '[' || c === '"') {
        const fim = c === '[' ? ']' : '"';
        const j = texto.indexOf(fim, i + 1);
        if (j < 0) throw erro(105, 'Identificador entre ' + c + fim + ' não fechado.', 'lote', { linha, origem });
        push('id', texto.slice(i + 1, j), i, { q: true });
        i = j + 1; continue;
      }
      if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(texto[i + 1] || ''))) {
        const m = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(texto.slice(i, i + 80));
        push('num', m[0], i); i += m[0].length; continue;
      }
      if (c === '@') {
        const m = /^@@?[\p{L}\p{N}_@#$]*/u.exec(texto.slice(i, i + 140));
        push('var', m[0], i); i += m[0].length; continue;
      }
      if (/[\p{L}_#]/u.test(c)) {
        const m = /^[\p{L}_#][\p{L}\p{N}_@#$]*/u.exec(texto.slice(i, i + 140));
        push('id', m[0], i); i += m[0].length; continue;
      }
      const dois = texto.substr(i, 2);
      if (['<=', '>=', '<>', '!=', '!<', '!>', '+=', '-=', '*=', '/=', '%='].indexOf(dois) >= 0) { push('op', dois, i); i += 2; continue; }
      if ('(),;.=<>+-*/%~&|^'.indexOf(c) >= 0) { push('op', c, i); i++; continue; }
      throw erro(102, "Sintaxe incorreta próxima a '" + c + "'.", 'lote', { linha, origem });
    }
    toks.push({ k: 'eof', v: '', linha, origem, pos: n });
    return toks;
  }

  /** Divide o script em lotes pelas linhas "GO". */
  function dividirLotes(texto) {
    const linhas = texto.replace(/\r\n?/g, '\n').split('\n');
    const lotes = [];
    let atual = [], ini = 1;
    linhas.forEach((l, i) => {
      if (/^\s*GO\s*(--.*)?$/i.test(l)) { lotes.push({ texto: atual.join('\n'), linha: ini }); atual = []; ini = i + 2; }
      else atual.push(l);
    });
    lotes.push({ texto: atual.join('\n'), linha: ini });
    return lotes.filter(l => l.texto.trim() !== '' && !/^\s*$/.test(l.texto.replace(/--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')));
  }

  // =====================================================================
  //  SINTAXE
  // =====================================================================
  const INICIO_STMT = new Set(('SELECT INSERT UPDATE DELETE DECLARE SET IF ELSE WHILE BEGIN END PRINT RETURN EXEC EXECUTE CREATE ALTER DROP COMMIT ROLLBACK ' +
    'RAISERROR THROW BREAK CONTINUE OPEN CLOSE FETCH DEALLOCATE TRUNCATE USE WITH SAVE GO').split(' '));
  const RESERVADAS = new Set(('SELECT FROM WHERE GROUP BY HAVING ORDER INNER LEFT RIGHT FULL OUTER CROSS JOIN ON AND OR NOT NULL IS IN LIKE BETWEEN EXISTS AS ' +
    'UNION ALL DISTINCT TOP INTO VALUES INSERT UPDATE DELETE SET DECLARE IF ELSE WHILE BEGIN END RETURN PRINT EXEC EXECUTE CREATE ALTER DROP TABLE ' +
    'PROCEDURE PROC TRIGGER VIEW FUNCTION CASE WHEN THEN COMMIT ROLLBACK TRAN TRANSACTION RAISERROR THROW BREAK CONTINUE WITH OPEN CLOSE FETCH ' +
    'DEALLOCATE CURSOR FOR TRUNCATE USE ASC DESC PRIMARY KEY FOREIGN REFERENCES DEFAULT CHECK CONSTRAINT UNIQUE EXCEPT INTERSECT OPTION APPLY OFFSET GO').split(' '));
  const AGREG = new Set(['COUNT', 'COUNT_BIG', 'SUM', 'AVG', 'MIN', 'MAX', 'STRING_AGG']);
  const FN_PARTE = new Set(['DATEADD', 'DATEDIFF', 'DATEDIFF_BIG', 'DATEPART', 'DATENAME', 'DATETRUNC']);

  class Parser {
    constructor(toks, texto) { this.t = toks; this.i = 0; this.texto = texto; }
    pk(o) { return this.t[Math.min(this.i + (o || 0), this.t.length - 1)]; }
    fim() { return this.pk().k === 'eof'; }
    ve(w, o) { const t = this.pk(o); return t.k === 'id' && !t.q && t.v.toUpperCase() === w; }
    veOp(v, o) { const t = this.pk(o); return t.k === 'op' && t.v === v; }
    aceita(w) { if (this.ve(w)) { this.i++; return true; } return false; }
    aceitaOp(v) { if (this.veOp(v)) { this.i++; return true; } return false; }
    erro(t) {
      t = t || this.pk();
      if (t.k === 'eof') return erro(102, 'Sintaxe incorreta: o código terminou antes do esperado (falta END, ) ou parte do comando?).', 'lote', { linha: t.linha, origem: t.origem });
      const txt = t.k === 'str' ? "'" + t.v + "'" : t.v;
      return erro(102, "Sintaxe incorreta próxima a '" + txt + "'.", 'lote', { linha: t.linha, origem: t.origem });
    }
    espera(w) { if (!this.aceita(w)) throw this.erro(); }
    esperaOp(v) { if (!this.aceitaOp(v)) throw this.erro(); }
    ident() {
      const t = this.pk();
      if (t.k !== 'id' || (!t.q && RESERVADAS.has(t.v.toUpperCase()))) throw this.erro();
      this.i++; return t.v;
    }
    nomeObjeto() {
      const partes = [this.ident()];
      while (this.veOp('.')) { this.i++; if (this.veOp('.')) continue; partes.push(this.ident()); }
      return partes[partes.length - 1];
    }
    ehAlias() { const t = this.pk(); return t.k === 'id' && (t.q || !RESERVADAS.has(t.v.toUpperCase())); }
    inteiro() { const t = this.pk(); let sinal = 1; if (this.veOp('-')) { this.i++; sinal = -1; } const u = this.pk(); if (u.k !== 'num') throw this.erro(u); this.i++; return sinal * Number(u.v); }

    tipo(ctxPadrao) {
      const L = this.pk().linha;
      const nome = this.ident();
      let a, b;
      if (this.aceitaOp('(')) {
        if (this.aceita('MAX')) a = -1; else a = this.inteiro();
        if (this.aceitaOp(',')) b = this.inteiro();
        this.esperaOp(')');
      }
      if (nome.toLowerCase() === 'float' || nome.toLowerCase() === 'datetime2' || nome.toLowerCase() === 'time') { a = undefined; b = undefined; }
      const t = normalizarTipo(nome, a, b, L);
      return ctxPadrao ? comTamanho(t, ctxPadrao) : t;
    }

    // ------------------------------------------------------------ lote
    lote() {
      const stmts = [];
      while (!this.fim()) {
        if (this.aceitaOp(';')) continue;
        stmts.push(this.stmt(stmts.length === 0));
      }
      stmts.forEach((s, i) => {
        if (i > 0 && s.primeira) throw erro(111, "'" + s.primeira + "' deve ser a primeira instrução em um lote de consulta. Separe com GO.", 'lote', { linha: s.linha, origem: s.origem });
      });
      return stmts;
    }
    bloco(ateEnd) {
      const lista = [];
      for (;;) {
        if (this.fim()) { if (ateEnd) throw erro(102, 'Sintaxe incorreta: falta o END que fecha o BEGIN da linha ' + ateEnd + '.', 'lote', { linha: this.pk().linha, origem: this.pk().origem }); break; }
        if (this.aceitaOp(';')) continue;
        if (ateEnd && this.ve('END')) break;
        lista.push(this.stmt(false));
      }
      return lista;
    }

    stmt(primeiro) {
      const t = this.pk();
      if (t.k !== 'id' || t.q) {
        if (t.k === 'op' && t.v === '(' ) throw naoSuportado('instrução começando com parêntese', t.linha);
        throw this.erro();
      }
      const w = t.v.toUpperCase();
      let st;
      switch (w) {
        case 'SELECT': st = { k: 'select', q: this.consulta() }; break;
        case 'WITH': throw naoSuportado('WITH (CTE)', t.linha);
        case 'INSERT': st = this.insert(); break;
        case 'UPDATE': st = this.update(); break;
        case 'DELETE': st = this.delete(); break;
        case 'TRUNCATE': this.i++; this.espera('TABLE'); st = { k: 'truncate', tabela: this.nomeObjeto() }; break;
        case 'DECLARE': st = this.declare(); break;
        case 'SET': st = this.set(); break;
        case 'IF': {
          this.i++;
          const c = this.cond();
          const entao = this.stmt(false);
          while (this.aceitaOp(';'));
          let senao = null;
          if (this.aceita('ELSE')) senao = this.stmt(false);
          st = { k: 'if', c, entao, senao }; break;
        }
        case 'WHILE': { this.i++; const c = this.cond(); st = { k: 'while', c, corpo: this.stmt(false) }; break; }
        case 'BEGIN': st = this.begin(); break;
        case 'PRINT': this.i++; st = { k: 'print', e: this.expr() }; break;
        case 'RETURN': {
          this.i++;
          const n = this.pk();
          const temExpr = !(n.k === 'eof' || (n.k === 'op' && n.v === ';') || (n.k === 'id' && !n.q && (INICIO_STMT.has(n.v.toUpperCase()) || n.v.toUpperCase() === 'END')));
          st = { k: 'return', e: temExpr ? this.expr() : null }; break;
        }
        case 'BREAK': this.i++; st = { k: 'break' }; break;
        case 'CONTINUE': this.i++; st = { k: 'continue' }; break;
        case 'COMMIT': case 'ROLLBACK': {
          this.i++;
          if (this.aceita('TRAN') || this.aceita('TRANSACTION') || this.aceita('WORK')) {
            const n = this.pk();
            if ((n.k === 'id' && !n.q && !RESERVADAS.has(n.v.toUpperCase()) && !INICIO_STMT.has(n.v.toUpperCase())) || n.k === 'var') this.i++;
          }
          st = { k: w === 'COMMIT' ? 'commit' : 'rollback' }; break;
        }
        case 'SAVE': throw naoSuportado('SAVE TRANSACTION', t.linha);
        case 'RAISERROR': {
          this.i++; this.esperaOp('(');
          const args = [this.expr()];
          while (this.aceitaOp(',')) args.push(this.expr());
          this.esperaOp(')');
          if (this.aceita('WITH')) { do { this.ident(); } while (this.aceitaOp(',')); }
          st = { k: 'raiserror', args }; break;
        }
        case 'THROW': {
          this.i++;
          const n = this.pk();
          if (n.k === 'num' || n.k === 'var' || (n.k === 'op' && n.v === '-')) {
            const a = this.expr(); this.esperaOp(','); const b = this.expr(); this.esperaOp(','); const c = this.expr();
            st = { k: 'throw', args: [a, b, c] };
          } else st = { k: 'throw', args: null };
          break;
        }
        case 'EXEC': case 'EXECUTE': this.i++; st = this.exec(); break;
        case 'CREATE': case 'ALTER': st = this.create(w); break;
        case 'DROP': st = this.drop(); break;
        case 'OPEN': case 'CLOSE': case 'DEALLOCATE': this.i++; st = { k: w.toLowerCase(), cursor: this.ident() }; break;
        case 'FETCH': {
          this.i++;
          let dir = 'NEXT';
          for (const d of ['NEXT', 'PRIOR', 'FIRST', 'LAST']) if (this.aceita(d)) dir = d;
          this.aceita('FROM');
          const cursor = this.ident();
          const vars = [];
          if (this.aceita('INTO')) { do { const v = this.pk(); if (v.k !== 'var') throw this.erro(); this.i++; vars.push(v.v); } while (this.aceitaOp(',')); }
          st = { k: 'fetch', dir, cursor, vars }; break;
        }
        case 'USE': this.i++; st = { k: 'use', nome: this.ident() }; break;
        case 'END': case 'ELSE': throw this.erro();
        default:
          if (primeiro && !RESERVADAS.has(w)) { st = this.exec(); break; }
          throw this.erro();
      }
      st.linha = t.linha; st.origem = t.origem;
      return st;
    }

    begin() {
      const L = this.pk().linha; this.i++;
      if (this.aceita('TRAN') || this.aceita('TRANSACTION')) {
        const n = this.pk();
        if ((n.k === 'id' && !n.q && !RESERVADAS.has(n.v.toUpperCase()) && !INICIO_STMT.has(n.v.toUpperCase())) || n.k === 'var') this.i++;
        return { k: 'begintran' };
      }
      if (this.ve('DISTRIBUTED')) throw naoSuportado('BEGIN DISTRIBUTED TRANSACTION', L);
      if (this.aceita('TRY')) {
        const corpo = this.blocoAte('TRY', L);
        this.espera('BEGIN'); this.espera('CATCH');
        const captura = this.blocoAte('CATCH', L);
        return { k: 'try', corpo, captura };
      }
      const corpo = this.bloco(L);
      this.espera('END');
      return { k: 'bloco', corpo };
    }
    blocoAte(pal, L) {
      const lista = [];
      for (;;) {
        if (this.fim()) throw erro(102, 'Sintaxe incorreta: falta END ' + pal + ' (bloco iniciado na linha ' + L + ').', 'lote', { linha: this.pk().linha, origem: this.pk().origem });
        if (this.aceitaOp(';')) continue;
        if (this.ve('END') && this.ve(pal, 1)) { this.i += 2; return lista; }
        lista.push(this.stmt(false));
      }
    }

    // ------------------------------------------------------------ SELECT
    consulta() {
      const corpo = this.spec();
      const uniao = [];
      for (;;) {
        if (this.ve('UNION')) { this.i++; const all = this.aceita('ALL'); uniao.push({ op: 'UNION', all, q: this.spec() }); }
        else if (this.ve('EXCEPT') || this.ve('INTERSECT')) { const op = this.pk().v.toUpperCase(); this.i++; uniao.push({ op, all: false, q: this.spec() }); }
        else break;
      }
      let ordem = null, offset = null, fetch = null;
      if (this.ve('ORDER')) {
        this.i++; this.espera('BY');
        ordem = [];
        do { const e = this.expr(); let desc = false; if (this.aceita('DESC')) desc = true; else this.aceita('ASC'); ordem.push({ e, desc }); } while (this.aceitaOp(','));
        if (this.aceita('OFFSET')) {
          offset = this.expr(); if (!this.aceita('ROWS')) this.espera('ROW');
          if (this.aceita('FETCH')) { if (!this.aceita('NEXT')) this.espera('FIRST'); fetch = this.expr(); if (!this.aceita('ROWS')) this.espera('ROW'); this.espera('ONLY'); }
        }
      }
      if (this.ve('OPTION')) throw naoSuportado('OPTION (...)', this.pk().linha);
      if (this.ve('FOR') && (this.ve('XML', 1) || this.ve('JSON', 1))) throw naoSuportado('FOR XML/JSON', this.pk().linha);
      return { corpo, uniao, ordem, offset, fetch };
    }
    spec() {
      const L = this.pk().linha;
      this.espera('SELECT');
      let distinct = false, top = null;
      if (this.aceita('DISTINCT')) distinct = true; else this.aceita('ALL');
      if (this.aceita('TOP')) {
        if (this.aceitaOp('(')) { top = { e: this.expr() }; this.esperaOp(')'); }
        else { const n = this.pk(); if (n.k !== 'num') throw this.erro(); this.i++; top = { e: { k: 'lit', val: litNum(n.v) } }; }
        if (this.aceita('PERCENT')) top.pct = true;
        if (this.ve('WITH') && this.ve('TIES', 1)) { this.i += 2; top.ties = true; }
      }
      const itens = [];
      do itens.push(this.itemSelect()); while (this.aceitaOp(','));
      let into = null, from = null, where = null, grupo = null, having = null;
      if (this.aceita('INTO')) into = this.ve('TABLE') ? this.erro() : this.nomeObjeto();
      if (this.aceita('FROM')) { from = [this.fonteJoin()]; while (this.aceitaOp(',')) from.push(this.fonteJoin()); }
      if (this.aceita('WHERE')) where = this.cond();
      if (this.ve('GROUP')) { this.i++; this.espera('BY'); grupo = []; do grupo.push(this.expr()); while (this.aceitaOp(',')); }
      if (this.aceita('HAVING')) having = this.cond();
      return { distinct, top, itens, into, from, where, grupo, having, linha: L };
    }
    itemSelect() {
      const t = this.pk();
      if (t.k === 'op' && t.v === '*') { this.i++; return { estrela: true }; }
      if (t.k === 'id' && this.veOp('.', 1) && this.veOp('*', 2)) { this.i += 3; return { estrela: true, tab: t.v }; }
      if (t.k === 'var' && !t.v.startsWith('@@')) {
        const o = this.pk(1);
        if (o.k === 'op' && ['=', '+=', '-=', '*=', '/=', '%='].indexOf(o.v) >= 0) { this.i += 2; return { atrib: t.v, op: o.v, e: this.expr() }; }
      }
      if ((t.k === 'id' && (t.q || !RESERVADAS.has(t.v.toUpperCase()))) || t.k === 'str') {
        if (this.veOp('=', 1)) { this.i += 2; return { e: this.expr(), alias: t.v }; }
      }
      const e = this.expr();
      let alias = null;
      if (this.aceita('AS')) { const a = this.pk(); if (a.k === 'str' || a.k === 'id') { this.i++; alias = a.v; } else throw this.erro(); }
      else if (this.pk().k === 'str' || this.ehAlias()) { alias = this.pk().v; this.i++; }
      return { e, alias };
    }
    fonteJoin() {
      let l = this.fonte();
      for (;;) {
        let tipo = null;
        if (this.ve('INNER')) { this.i++; this.espera('JOIN'); tipo = 'INNER'; }
        else if (this.ve('JOIN')) { this.i++; tipo = 'INNER'; }
        else if (this.ve('LEFT') || this.ve('RIGHT') || this.ve('FULL')) { tipo = this.pk().v.toUpperCase(); this.i++; this.aceita('OUTER'); this.espera('JOIN'); }
        else if (this.ve('CROSS')) { this.i++; if (this.ve('APPLY')) throw naoSuportado('CROSS APPLY', this.pk().linha); this.espera('JOIN'); tipo = 'CROSS'; }
        else if (this.ve('OUTER') && this.ve('APPLY', 1)) throw naoSuportado('OUTER APPLY', this.pk().linha);
        else break;
        const r = this.fonte();
        let on = null;
        if (tipo !== 'CROSS') { this.espera('ON'); on = this.cond(); }
        l = { k: 'join', tipo, l, r, on };
      }
      return l;
    }
    fonte() {
      const L = this.pk().linha;
      if (this.aceitaOp('(')) {
        if (this.ve('SELECT')) {
          const q = this.consulta(); this.esperaOp(')');
          this.aceita('AS');
          if (!this.ehAlias()) throw erro(102, 'Sintaxe incorreta: a subconsulta no FROM (tabela derivada) precisa de um apelido. Ex.: (SELECT ...) AS x', 'lote', { linha: this.pk().linha, origem: this.pk().origem });
          const alias = this.ident();
          let cols = null;
          if (this.aceitaOp('(')) { cols = []; do cols.push(this.ident()); while (this.aceitaOp(',')); this.esperaOp(')'); }
          return { k: 'derivada', q, alias, cols, linha: L };
        }
        const j = this.fonteJoin(); this.esperaOp(')'); return j;
      }
      let nome;
      if (this.pk().k === 'var') { nome = this.pk().v; this.i++; }
      else nome = this.nomeObjeto();
      let args = null;
      if (this.aceitaOp('(')) { args = []; if (!this.veOp(')')) { do args.push(this.expr()); while (this.aceitaOp(',')); } this.esperaOp(')'); }
      let alias = null;
      if (this.aceita('AS')) alias = this.ident();
      else if (this.ehAlias()) alias = this.ident();
      if (this.ve('WITH') && this.veOp('(', 1)) { this.i += 2; while (!this.aceitaOp(')')) { if (this.fim()) throw this.erro(); this.i++; } }
      return args ? { k: 'tvf', nome, args, alias, linha: L } : { k: 'tab', nome, alias, linha: L };
    }

    // ------------------------------------------------------------ DML
    insert() {
      this.i++; this.aceita('INTO');
      let tabela;
      if (this.pk().k === 'var') { tabela = this.pk().v; this.i++; } else tabela = this.nomeObjeto();
      let cols = null;
      if (this.veOp('(') && !this.ve('SELECT', 1)) { this.i++; cols = []; do cols.push(this.nomeColuna()); while (this.aceitaOp(',')); this.esperaOp(')'); }
      if (this.ve('OUTPUT')) throw naoSuportado('OUTPUT em INSERT', this.pk().linha);
      if (this.aceita('VALUES')) {
        const linhas = [];
        do {
          this.esperaOp('(');
          const l = [];
          do { if (this.aceita('DEFAULT')) l.push({ k: 'padrao' }); else l.push(this.expr()); } while (this.aceitaOp(','));
          this.esperaOp(')');
          linhas.push(l);
        } while (this.aceitaOp(','));
        return { k: 'insert', tabela, cols, valores: linhas };
      }
      if (this.ve('SELECT')) return { k: 'insert', tabela, cols, q: this.consulta() };
      if (this.aceitaOp('(')) { const q = this.consulta(); this.esperaOp(')'); return { k: 'insert', tabela, cols, q }; }
      if (this.ve('EXEC') || this.ve('EXECUTE')) { this.i++; return { k: 'insert', tabela, cols, exec: this.exec() }; }
      if (this.aceita('DEFAULT')) { this.espera('VALUES'); return { k: 'insert', tabela, cols, valores: [[]], padrao: true }; }
      throw this.erro();
    }
    nomeColuna() { const p = [this.ident()]; while (this.aceitaOp('.')) p.push(this.ident()); return p[p.length - 1]; }
    update() {
      this.i++;
      if (this.ve('TOP')) throw naoSuportado('UPDATE TOP', this.pk().linha);
      let alvo;
      if (this.pk().k === 'var') { alvo = this.pk().v; this.i++; } else alvo = this.nomeObjeto();
      if (this.ve('WITH') && this.veOp('(', 1)) { this.i += 2; while (!this.aceitaOp(')')) this.i++; }
      this.espera('SET');
      const sets = [];
      do {
        const t = this.pk();
        if (t.k === 'var') {
          this.i++; const o = this.pk();
          if (o.k !== 'op' || ['=', '+=', '-=', '*=', '/=', '%='].indexOf(o.v) < 0) throw this.erro();
          this.i++;
          let col = null;
          if (this.pk().k === 'id' && this.veOp('=', 1) && !this.veOp('.', 1)) { col = this.ident(); this.i++; }
          sets.push({ v: t.v, op: o.v, col, e: this.expr() });
        } else {
          const col = this.nomeColuna();
          const o = this.pk();
          if (o.k !== 'op' || ['=', '+=', '-=', '*=', '/=', '%='].indexOf(o.v) < 0) throw this.erro();
          this.i++;
          if (this.aceita('DEFAULT')) sets.push({ col, op: '=', e: { k: 'padrao' } });
          else sets.push({ col, op: o.v, e: this.expr() });
        }
      } while (this.aceitaOp(','));
      if (this.ve('OUTPUT')) throw naoSuportado('OUTPUT em UPDATE', this.pk().linha);
      let from = null, where = null;
      if (this.aceita('FROM')) { from = [this.fonteJoin()]; while (this.aceitaOp(',')) from.push(this.fonteJoin()); }
      if (this.aceita('WHERE')) { if (this.ve('CURRENT')) throw naoSuportado('WHERE CURRENT OF', this.pk().linha); where = this.cond(); }
      return { k: 'update', alvo, sets, from, where };
    }
    delete() {
      this.i++;
      if (this.ve('TOP')) throw naoSuportado('DELETE TOP', this.pk().linha);
      this.aceita('FROM');
      let alvo;
      if (this.pk().k === 'var') { alvo = this.pk().v; this.i++; } else alvo = this.nomeObjeto();
      let from = null, where = null;
      if (this.ve('OUTPUT')) throw naoSuportado('OUTPUT em DELETE', this.pk().linha);
      if (this.aceita('FROM')) { from = [this.fonteJoin()]; while (this.aceitaOp(',')) from.push(this.fonteJoin()); }
      if (this.aceita('WHERE')) { if (this.ve('CURRENT')) throw naoSuportado('WHERE CURRENT OF', this.pk().linha); where = this.cond(); }
      return { k: 'delete', alvo, from, where };
    }

    // ------------------------------------------------------------ variáveis
    declare() {
      this.i++;
      const t = this.pk();
      if (t.k === 'id') {
        const nome = this.ident();
        this.aceita('INSENSITIVE'); this.aceita('SCROLL');
        this.espera('CURSOR');
        while (this.pk().k === 'id' && !this.ve('FOR')) this.i++;
        this.espera('FOR');
        const q = this.consulta();
        if (this.ve('FOR')) { this.i++; if (this.aceita('UPDATE')) { if (this.aceita('OF')) { do this.ident(); while (this.aceitaOp(',')); } } else { this.espera('READ'); this.espera('ONLY'); } }
        return { k: 'cursor', nome, q };
      }
      const vars = [];
      do {
        const v = this.pk();
        if (v.k !== 'var' || v.v.startsWith('@@')) throw this.erro();
        this.i++;
        this.aceita('AS');
        if (this.aceita('TABLE')) { vars.push({ nome: v.v, tabela: this.defsTabela(v.v), linha: v.linha }); continue; }
        if (this.ve('CURSOR')) throw naoSuportado('variável de cursor', v.linha);
        const tipo = this.tipo(1);
        let ini = null;
        if (this.aceitaOp('=')) ini = this.expr();
        vars.push({ nome: v.v, tipo, ini, linha: v.linha });
      } while (this.aceitaOp(','));
      return { k: 'declare', vars };
    }
    set() {
      this.i++;
      const t = this.pk();
      if (t.k === 'var') {
        this.i++;
        const o = this.pk();
        if (o.k !== 'op' || ['=', '+=', '-=', '*=', '/=', '%='].indexOf(o.v) < 0) throw this.erro();
        this.i++;
        if (this.ve('CURSOR')) throw naoSuportado('variável de cursor', t.linha);
        return { k: 'setvar', v: t.v, op: o.v, e: this.expr() };
      }
      const opc = this.ident().toUpperCase();
      if (opc === 'IDENTITY_INSERT') { const tab = this.nomeObjeto(); const on = this.aceita('ON'); if (!on) this.espera('OFF'); return { k: 'setopt', opc, tab, on }; }
      if (opc === 'TRANSACTION') { while (!this.fim() && this.pk().k === 'id' && !INICIO_STMT.has(this.pk().v.toUpperCase())) this.i++; return { k: 'setopt', opc }; }
      if (opc === 'DATEFORMAT' || opc === 'LANGUAGE' || opc === 'DATEFIRST') { const v = this.pk(); this.i++; return { k: 'setopt', opc, valor: v.v }; }
      const outras = [opc];
      while (this.aceitaOp(',')) outras.push(this.ident().toUpperCase());
      const on = this.aceita('ON'); if (!on) this.espera('OFF');
      return { k: 'setopt', opc: outras[0], todas: outras, on };
    }

    // ------------------------------------------------------------ EXEC
    exec() {
      const L = this.pk().linha;
      if (this.aceitaOp('(')) { const e = this.expr(); this.esperaOp(')'); return { k: 'execdin', e }; }
      let ret = null;
      if (this.pk().k === 'var' && this.veOp('=', 1)) { ret = this.pk().v; this.i += 2; }
      const nome = this.nomeObjeto();
      const args = [];
      const n = this.pk();
      const nu = n.k === 'id' && !n.q ? n.v.toUpperCase() : '';
      const temArgs = !(n.k === 'eof' || (n.k === 'op' && n.v === ';') || (nu && nu !== 'NULL' && nu !== 'DEFAULT' && (INICIO_STMT.has(nu) || RESERVADAS.has(nu))));
      if (temArgs) {
        do {
          let param = null;
          if (this.pk().k === 'var' && this.veOp('=', 1)) { param = this.pk().v; this.i += 2; }
          const a = this.pk();
          let val;
          if (a.k === 'op' && (a.v === '-' || a.v === '+') && this.pk(1).k === 'num') { this.i += 2; val = { k: 'lit', val: litNum((a.v === '-' ? '-' : '') + this.pk(-1).v) }; }
          else if (a.k === 'num') { this.i++; val = { k: 'lit', val: litNum(a.v) }; }
          else if (a.k === 'str') { this.i++; val = { k: 'lit', val: litStr(a) }; }
          else if (a.k === 'var') { this.i++; val = a.v.startsWith('@@') ? { k: 'gvar', nome: a.v.toUpperCase() } : { k: 'var', nome: a.v, linha: a.linha }; }
          else if (a.k === 'id' && !a.q && a.v.toUpperCase() === 'NULL') { this.i++; val = { k: 'lit', val: null }; }
          else if (a.k === 'id' && !a.q && a.v.toUpperCase() === 'DEFAULT') { this.i++; val = { k: 'padrao' }; }
          else if (a.k === 'id') { this.i++; val = { k: 'lit', val: V(tVar(a.v.length), a.v) }; }
          else throw this.erro();
          if (this.veOp('(') || (this.pk().k === 'op' && ['+', '-', '*', '/', '%'].indexOf(this.pk().v) >= 0))
            throw erro(102, "Sintaxe incorreta próxima a '" + this.pk().v + "'. No EXEC, cada argumento deve ser uma constante ou variável (calcule a expressão antes, numa variável).", 'lote', { linha: this.pk().linha, origem: this.pk().origem });
          let saida = false;
          if (this.aceita('OUTPUT') || this.aceita('OUT')) saida = true;
          args.push({ param, val, saida });
        } while (this.aceitaOp(','));
      }
      return { k: 'exec', nome, args, ret, linha: L };
    }

    // ------------------------------------------------------------ DDL
    create(w) {
      const L = this.pk().linha, pos0 = this.pk().pos;
      this.i++;
      let modo = w === 'ALTER' ? 'alter' : 'create';
      if (w === 'CREATE' && this.ve('OR') && this.ve('ALTER', 1)) { this.i += 2; modo = 'createoralter'; }
      const texto = () => this.texto.slice(pos0).trim();
      if (this.aceita('PROCEDURE') || this.aceita('PROC')) {
        const nome = this.nomeObjeto();
        if (this.ve('OR') ) throw this.erro();
        const params = this.params(true);
        if (this.aceita('WITH')) { do this.ident(); while (this.aceitaOp(',')); }
        if (this.ve('FOR') && this.ve('REPLICATION', 1)) this.i += 2;
        this.espera('AS');
        const corpo = this.bloco(0);
        return { k: 'cproc', modo, nome, params, corpo, fonte: texto(), primeira: (w === 'ALTER' ? 'ALTER' : 'CREATE') + ' PROCEDURE' };
      }
      if (this.aceita('TRIGGER')) {
        const nome = this.nomeObjeto();
        this.espera('ON');
        if (this.ve('DATABASE') || this.ve('ALL')) throw naoSuportado('trigger de DDL (ON DATABASE)', L);
        const tabela = this.nomeObjeto();
        if (this.aceita('WITH')) { do this.ident(); while (this.aceitaOp(',')); }
        let momento;
        if (this.aceita('AFTER') || this.aceita('FOR')) momento = 'AFTER';
        else if (this.aceita('INSTEAD')) { this.espera('OF'); momento = 'INSTEAD'; }
        else throw this.erro();
        const eventos = [];
        do {
          const e = this.pk();
          if (!(e.k === 'id' && ['INSERT', 'UPDATE', 'DELETE'].indexOf(e.v.toUpperCase()) >= 0)) throw this.erro();
          this.i++; eventos.push(e.v.toUpperCase());
        } while (this.aceitaOp(','));
        if (this.ve('NOT')) { this.i++; this.espera('FOR'); this.espera('REPLICATION'); }
        this.espera('AS');
        const corpo = this.bloco(0);
        return { k: 'cgat', modo, nome, tabela, momento, eventos, corpo, fonte: texto(), primeira: (w === 'ALTER' ? 'ALTER' : 'CREATE') + ' TRIGGER' };
      }
      if (this.aceita('VIEW')) {
        const nome = this.nomeObjeto();
        let cols = null;
        if (this.aceitaOp('(')) { cols = []; do cols.push(this.ident()); while (this.aceitaOp(',')); this.esperaOp(')'); }
        if (this.aceita('WITH')) { do this.ident(); while (this.aceitaOp(',')); }
        this.espera('AS');
        const q = this.consulta();
        while (this.aceitaOp(';'));
        if (!this.fim()) throw this.erro();
        return { k: 'cview', modo, nome, cols, q, fonte: texto(), primeira: (w === 'ALTER' ? 'ALTER' : 'CREATE') + ' VIEW' };
      }
      if (this.aceita('FUNCTION')) {
        const nome = this.nomeObjeto();
        this.esperaOp('(');
        const params = this.veOp(')') ? [] : this.params(false);
        this.esperaOp(')');
        this.espera('RETURNS');
        if (this.pk().k === 'var') throw naoSuportado('função com tabela de retorno nomeada (RETURNS @t TABLE)', L);
        if (this.aceita('TABLE')) {
          if (this.aceita('WITH')) { do this.ident(); while (this.aceitaOp(',')); }
          this.espera('AS'); this.espera('RETURN');
          let q;
          if (this.aceitaOp('(')) { q = this.consulta(); this.esperaOp(')'); } else q = this.consulta();
          while (this.aceitaOp(';'));
          if (!this.fim()) throw this.erro();
          return { k: 'cfunc', modo, nome, params, tabela: true, q, fonte: texto(), primeira: (w === 'ALTER' ? 'ALTER' : 'CREATE') + ' FUNCTION' };
        }
        const ret = this.tipo(1);
        if (this.aceita('WITH')) { do this.ident(); while (this.aceitaOp(',')); }
        this.aceita('AS');
        const Lb = this.pk().linha;
        this.espera('BEGIN');
        const corpo = this.bloco(Lb);
        this.espera('END');
        while (this.aceitaOp(';'));
        if (!this.fim()) throw this.erro();
        return { k: 'cfunc', modo, nome, params, ret, corpo, fonte: texto(), primeira: (w === 'ALTER' ? 'ALTER' : 'CREATE') + ' FUNCTION' };
      }
      if (this.aceita('TABLE')) {
        const nome = this.nomeObjeto();
        if (w === 'ALTER') return this.alterTable(nome);
        return { k: 'ctable', nome, def: this.defsTabela(nome) };
      }
      if (this.ve('UNIQUE') || this.ve('CLUSTERED') || this.ve('NONCLUSTERED') || this.ve('INDEX')) {
        while (!this.aceita('INDEX')) this.i++;
        this.ident(); this.espera('ON'); this.nomeObjeto(); this.esperaOp('(');
        while (!this.aceitaOp(')')) { if (this.fim()) throw this.erro(); this.i++; }
        return { k: 'nada' };
      }
      if (this.ve('DATABASE') || this.ve('SCHEMA') || this.ve('LOGIN') || this.ve('USER') || this.ve('TYPE') || this.ve('SEQUENCE')) throw naoSuportado('CREATE ' + this.pk().v.toUpperCase(), L);
      throw this.erro();
    }
    params(parenOpcional) {
      const ps = [];
      const comParen = parenOpcional && this.aceitaOp('(');
      if (comParen && this.aceitaOp(')')) return ps;
      if (this.pk().k !== 'var') { if (comParen) throw this.erro(); return ps; }
      do {
        const v = this.pk(); if (v.k !== 'var') throw this.erro(); this.i++;
        this.aceita('AS');
        const tipo = this.tipo(1);
        this.aceita('VARYING');
        let padrao;
        if (this.aceitaOp('=')) {
          const a = this.pk();
          if (a.k === 'op' && (a.v === '-' || a.v === '+') && this.pk(1).k === 'num') { this.i += 2; padrao = { k: 'lit', val: litNum((a.v === '-' ? '-' : '') + this.pk(-1).v) }; }
          else if (a.k === 'num') { this.i++; padrao = { k: 'lit', val: litNum(a.v) }; }
          else if (a.k === 'str') { this.i++; padrao = { k: 'lit', val: litStr(a) }; }
          else if (a.k === 'id' && a.v.toUpperCase() === 'NULL') { this.i++; padrao = { k: 'lit', val: null }; }
          else if (a.k === 'id') { this.i++; padrao = { k: 'lit', val: V(tVar(a.v.length), a.v) }; }
          else throw this.erro();
        }
        let saida = false;
        if (this.aceita('OUTPUT') || this.aceita('OUT')) saida = true;
        this.aceita('READONLY');
        ps.push({ nome: v.v, tipo, padrao, saida });
      } while (this.aceitaOp(','));
      if (comParen) this.esperaOp(')');
      return ps;
    }
    defsTabela(nomeTab) {
      this.esperaOp('(');
      const cols = [], restr = [];
      do {
        if (this.veOp(')')) break;
        if (this.ve('CONSTRAINT') || this.ve('PRIMARY') || this.ve('UNIQUE') || this.ve('FOREIGN') || this.ve('CHECK')) restr.push(this.restricaoTabela());
        else cols.push(this.defColuna(restr));
      } while (this.aceitaOp(','));
      this.esperaOp(')');
      return { cols, restr };
    }
    defColuna(restr) {
      const L = this.pk().linha;
      const nome = this.ident();
      if (this.ve('AS')) throw naoSuportado('coluna calculada', L);
      const tipo = this.tipo(1);
      const c = { nome, tipo, nulo: true, ident: null, padrao: null, linha: L };
      for (;;) {
        if (this.aceita('IDENTITY')) {
          c.ident = { seed: 1, inc: 1 };
          if (this.aceitaOp('(')) { c.ident.seed = this.inteiro(); this.esperaOp(','); c.ident.inc = this.inteiro(); this.esperaOp(')'); }
          c.nulo = false;
        } else if (this.ve('NOT') && this.ve('NULL', 1)) { this.i += 2; c.nulo = false; c.notNullExplicito = true; }
        else if (this.aceita('NULL')) c.nulo = true;
        else if (this.aceita('COLLATE')) this.ident();
        else if (this.ve('CONSTRAINT') || this.ve('PRIMARY') || this.ve('UNIQUE') || this.ve('DEFAULT') || this.ve('CHECK') || this.ve('REFERENCES') || this.ve('FOREIGN')) {
          let nomeR = null;
          if (this.aceita('CONSTRAINT')) nomeR = this.ident();
          if (this.ve('PRIMARY')) { this.i++; this.espera('KEY'); this.aceita('CLUSTERED') || this.aceita('NONCLUSTERED'); restr.push({ tipo: 'PK', nome: nomeR, cols: [nome], linha: L }); }
          else if (this.aceita('UNIQUE')) { this.aceita('CLUSTERED') || this.aceita('NONCLUSTERED'); restr.push({ tipo: 'UQ', nome: nomeR, cols: [nome], linha: L }); }
          else if (this.aceita('DEFAULT')) c.padrao = this.expr();
          else if (this.aceita('CHECK')) { this.esperaOp('('); restr.push({ tipo: 'CK', nome: nomeR, cond: this.cond(), col: nome, linha: L }); this.esperaOp(')'); }
          else { if (this.aceita('FOREIGN')) this.espera('KEY'); restr.push(Object.assign({ tipo: 'FK', nome: nomeR, cols: [nome], linha: L }, this.referencia())); }
        } else break;
      }
      return c;
    }
    referencia() {
      this.espera('REFERENCES');
      const ref = this.nomeObjeto();
      let refCols = null;
      if (this.aceitaOp('(')) { refCols = []; do refCols.push(this.ident()); while (this.aceitaOp(',')); this.esperaOp(')'); }
      let onDelete = 'NO ACTION', onUpdate = 'NO ACTION';
      while (this.ve('ON')) {
        this.i++;
        const ev = this.aceita('DELETE') ? 'D' : (this.espera('UPDATE'), 'U');
        let acao;
        if (this.aceita('CASCADE')) acao = 'CASCADE';
        else if (this.ve('SET')) { this.i++; if (this.aceita('NULL')) acao = 'SET NULL'; else { this.espera('DEFAULT'); acao = 'SET DEFAULT'; } }
        else { this.espera('NO'); this.espera('ACTION'); acao = 'NO ACTION'; }
        if (ev === 'D') onDelete = acao; else onUpdate = acao;
      }
      return { ref, refCols, onDelete, onUpdate };
    }
    restricaoTabela() {
      const L = this.pk().linha;
      let nome = null;
      if (this.aceita('CONSTRAINT')) nome = this.ident();
      const lista = () => { const c = []; this.esperaOp('('); do { c.push(this.ident()); this.aceita('ASC') || this.aceita('DESC'); } while (this.aceitaOp(',')); this.esperaOp(')'); return c; };
      if (this.ve('PRIMARY')) { this.i++; this.espera('KEY'); this.aceita('CLUSTERED') || this.aceita('NONCLUSTERED'); return { tipo: 'PK', nome, cols: lista(), linha: L }; }
      if (this.aceita('UNIQUE')) { this.aceita('CLUSTERED') || this.aceita('NONCLUSTERED'); return { tipo: 'UQ', nome, cols: lista(), linha: L }; }
      if (this.aceita('FOREIGN')) { this.espera('KEY'); const cols = lista(); return Object.assign({ tipo: 'FK', nome, cols, linha: L }, this.referencia()); }
      if (this.aceita('CHECK')) { this.esperaOp('('); const c = this.cond(); this.esperaOp(')'); return { tipo: 'CK', nome, cond: c, linha: L }; }
      throw this.erro();
    }
    alterTable(nome) {
      if (this.aceita('ADD')) {
        const cols = [], restr = [];
        do {
          if (this.ve('CONSTRAINT') || this.ve('PRIMARY') || this.ve('UNIQUE') || this.ve('FOREIGN') || this.ve('CHECK')) restr.push(this.restricaoTabela());
          else cols.push(this.defColuna(restr));
        } while (this.aceitaOp(','));
        return { k: 'altertable', nome, add: { cols, restr } };
      }
      if (this.aceita('DROP')) {
        if (this.aceita('COLUMN')) { const cols = []; do cols.push(this.ident()); while (this.aceitaOp(',')); return { k: 'altertable', nome, dropCols: cols }; }
        if (this.aceita('CONSTRAINT')) { const n = this.ident(); return { k: 'altertable', nome, dropRestr: n }; }
      }
      throw naoSuportado('esta forma de ALTER TABLE', this.pk().linha);
    }
    drop() {
      this.i++;
      const t = this.pk();
      const tipos = { TABLE: 'tabela', PROCEDURE: 'proc', PROC: 'proc', TRIGGER: 'gat', VIEW: 'view', FUNCTION: 'func', INDEX: 'indice' };
      const tipo = t.k === 'id' ? tipos[t.v.toUpperCase()] : null;
      if (!tipo) throw this.erro();
      this.i++;
      let seExiste = false;
      if (this.ve('IF') && this.ve('EXISTS', 1)) { this.i += 2; seExiste = true; }
      const nomes = [];
      do { nomes.push(this.nomeObjeto()); if (tipo === 'indice' && this.aceita('ON')) this.nomeObjeto(); } while (this.aceitaOp(','));
      return { k: 'drop', tipo, nomes, seExiste };
    }

    // ------------------------------------------------------------ expressões
    expr() { return this.aditiva(); }
    aditiva() {
      let a = this.multiplicativa();
      for (;;) {
        const t = this.pk();
        if (t.k === 'op' && (t.v === '+' || t.v === '-' || t.v === '&' || t.v === '|' || t.v === '^')) { this.i++; a = { k: 'bin', op: t.v, a, b: this.multiplicativa(), linha: t.linha }; }
        else return a;
      }
    }
    multiplicativa() {
      let a = this.unaria();
      for (;;) {
        const t = this.pk();
        if (t.k === 'op' && (t.v === '*' || t.v === '/' || t.v === '%')) { this.i++; a = { k: 'bin', op: t.v, a, b: this.unaria(), linha: t.linha }; }
        else return a;
      }
    }
    unaria() {
      if (this.veOp('-')) {
        this.i++;
        const n = this.pk();
        if (n.k === 'num') { this.i++; return { k: 'lit', val: litNum('-' + n.v) }; }
        return { k: 'neg', e: this.unaria() };
      }
      if (this.veOp('+')) { this.i++; return this.unaria(); }
      if (this.veOp('~')) { this.i++; return { k: 'bitnot', e: this.unaria() }; }
      return this.primaria();
    }
    primaria() {
      const t = this.pk();
      if (t.k === 'num') { this.i++; return { k: 'lit', val: litNum(t.v) }; }
      if (t.k === 'str') { this.i++; return { k: 'lit', val: litStr(t) }; }
      if (t.k === 'var') { this.i++; return t.v.startsWith('@@') ? { k: 'gvar', nome: t.v.toUpperCase(), linha: t.linha } : { k: 'var', nome: t.v, linha: t.linha }; }
      if (t.k === 'op' && t.v === '(') {
        this.i++;
        if (this.ve('SELECT')) { const q = this.consulta(); this.esperaOp(')'); return { k: 'sub', q, linha: t.linha }; }
        const e = this.expr(); this.esperaOp(')'); return e;
      }
      if (t.k !== 'id') throw this.erro();
      const u = t.q ? '' : t.v.toUpperCase();
      if (u === 'NULL') { this.i++; return { k: 'lit', val: null }; }
      if (u === 'CASE') return this.caso();
      if (u === 'CAST' || u === 'TRY_CAST') {
        this.i++; this.esperaOp('(');
        const e = this.expr(); this.espera('AS'); const tp = this.tipo(30); this.esperaOp(')');
        return { k: 'cast', e, t: tp, tenta: u === 'TRY_CAST', linha: t.linha };
      }
      if (u === 'CONVERT' || u === 'TRY_CONVERT') {
        this.i++; this.esperaOp('(');
        const tp = this.tipo(30); this.esperaOp(',');
        const e = this.expr();
        let estilo = null; if (this.aceitaOp(',')) estilo = this.expr();
        this.esperaOp(')');
        return { k: 'cast', e, t: tp, estilo, tenta: u === 'TRY_CONVERT', linha: t.linha };
      }
      if (u === 'IIF') { this.i++; this.esperaOp('('); const c = this.cond(); this.esperaOp(','); const a = this.expr(); this.esperaOp(','); const b = this.expr(); this.esperaOp(')'); return { k: 'caso', whens: [{ c, r: a }], senao: b, linha: t.linha }; }
      if (u === 'CURRENT_TIMESTAMP') { this.i++; return { k: 'fn', nome: 'GETDATE', args: [], linha: t.linha }; }
      if (u === 'CURRENT_USER' || u === 'SESSION_USER' || u === 'SYSTEM_USER' || u === 'USER') { this.i++; return { k: 'fn', nome: 'USER_NAME', args: [], linha: t.linha }; }
      if (u === 'EXISTS') throw erro(4145, "Uma expressão de tipo não booliano foi especificada onde se espera um valor, próximo de 'EXISTS'. Use EXISTS em IF/WHERE ou dentro de CASE WHEN.", 'lote', { linha: t.linha, origem: t.origem });
      if (!t.q && RESERVADAS.has(u) && !(u === 'LEFT' || u === 'RIGHT' || u === 'UPDATE') ) throw this.erro();
      // nome (com partes) ou função
      const partes = [t.v]; this.i++;
      while (this.veOp('.')) { this.i++; if (this.veOp('.')) continue; const p = this.pk(); if (p.k !== 'id') throw this.erro(); partes.push(p.v); this.i++; }
      if (this.veOp('(')) {
        this.i++;
        const nome = partes[partes.length - 1];
        const NOME = nome.toUpperCase();
        const args = [];
        let distinct = false;
        if (this.veOp(')')) { this.i++; }
        else {
          if (partes.length === 1 && FN_PARTE.has(NOME)) {
            const p = this.pk();
            if (p.k !== 'id') throw erro(1023, 'Parâmetro inválido 1 especificado para ' + nome.toLowerCase() + '. Use uma parte de data sem aspas, ex.: DAY, MONTH, HOUR.', 'lote', { linha: p.linha, origem: p.origem });
            this.i++; args.push({ k: 'parte', v: p.v.toUpperCase(), linha: p.linha });
            if (!this.veOp(')')) this.esperaOp(',');
          }
          if (this.veOp('*') && (NOME === 'COUNT' || NOME === 'COUNT_BIG')) { this.i++; args.push({ k: 'estrela' }); }
          else if (!this.veOp(')')) {
            if (this.aceita('DISTINCT')) distinct = true; else this.aceita('ALL');
            do args.push(this.expr()); while (this.aceitaOp(','));
          }
          this.esperaOp(')');
        }
        if (this.ve('OVER')) throw naoSuportado('funções de janela (OVER)', t.linha);
        if (this.ve('WITHIN')) { this.i++; this.espera('GROUP'); this.esperaOp('('); while (!this.aceitaOp(')')) this.i++; }
        return { k: 'fn', nome: NOME, nomeOrig: nome, esquema: partes.length > 1 ? partes[0] : null, args, distinct, linha: t.linha };
      }
      return { k: 'col', partes, linha: t.linha };
    }
    caso() {
      const L = this.pk().linha;
      this.i++;
      let base = null;
      if (!this.ve('WHEN')) base = this.expr();
      const whens = [];
      while (this.aceita('WHEN')) {
        const c = base ? this.expr() : this.cond();
        this.espera('THEN');
        whens.push({ c, r: this.expr() });
      }
      if (!whens.length) throw this.erro();
      let senao = null;
      if (this.aceita('ELSE')) senao = this.expr();
      this.espera('END');
      return { k: 'caso', base, whens, senao, linha: L };
    }

    // ------------------------------------------------------------ condições
    cond() {
      let a = this.condE();
      while (this.ve('OR')) { this.i++; a = { k: 'or', a, b: this.condE() }; }
      return a;
    }
    condE() {
      let a = this.condNao();
      while (this.ve('AND')) { this.i++; a = { k: 'and', a, b: this.condNao() }; }
      return a;
    }
    condNao() {
      if (this.ve('NOT')) { this.i++; return { k: 'not', e: this.condNao() }; }
      return this.predicado();
    }
    predicado() {
      const t = this.pk();
      if (this.ve('EXISTS')) { this.i++; this.esperaOp('('); const q = this.consulta(); this.esperaOp(')'); return { k: 'exists', q }; }
      if (this.veOp('(') && !this.ve('SELECT', 1)) {
        const salvo = this.i;
        try {
          this.i++;
          const c = this.cond();
          if (this.aceitaOp(')')) {
            const n = this.pk();
            const continua = (n.k === 'op' && ['=', '<>', '!=', '<', '>', '<=', '>=', '!<', '!>', '+', '-', '*', '/', '%'].indexOf(n.v) >= 0) ||
              (n.k === 'id' && !n.q && ['IS', 'IN', 'BETWEEN', 'LIKE'].indexOf(n.v.toUpperCase()) >= 0) || (this.ve('NOT') && (this.ve('IN', 1) || this.ve('LIKE', 1) || this.ve('BETWEEN', 1)));
            if (!continua) return c;
          }
        } catch (e) { if (!(e instanceof ErroSQL)) throw e; }
        this.i = salvo;
      }
      const a = this.expr();
      if (a.k === 'fn' && a.nome === 'UPDATE' && !a.esquema) {
        const n = this.pk();
        const ehCmp = n.k === 'op' && ['=', '<>', '!=', '<', '>', '<=', '>='].indexOf(n.v) >= 0;
        if (!ehCmp) { if (a.args.length !== 1 || a.args[0].k !== 'col') throw this.erro(); return { k: 'atualizada', col: a.args[0].partes[a.args[0].partes.length - 1] }; }
      }
      const o = this.pk();
      if (o.k === 'op' && ['=', '<>', '!=', '<', '>', '<=', '>=', '!<', '!>'].indexOf(o.v) >= 0) {
        this.i++;
        if (this.ve('ANY') || this.ve('SOME') || this.ve('ALL')) throw naoSuportado('ANY/SOME/ALL', o.linha);
        const op = o.v === '!=' ? '<>' : o.v === '!<' ? '>=' : o.v === '!>' ? '<=' : o.v;
        return { k: 'cmp', op, a, b: this.expr(), linha: o.linha };
      }
      let neg = false;
      if (this.ve('NOT') && (this.ve('IN', 1) || this.ve('LIKE', 1) || this.ve('BETWEEN', 1))) { this.i++; neg = true; }
      if (this.aceita('IS')) { const n = this.aceita('NOT'); this.espera('NULL'); return { k: 'isnull', e: a, neg: n }; }
      if (this.aceita('BETWEEN')) { const lo = this.expr(); this.espera('AND'); const hi = this.expr(); return { k: 'between', e: a, lo, hi, neg }; }
      if (this.aceita('IN')) {
        this.esperaOp('(');
        if (this.ve('SELECT')) { const q = this.consulta(); this.esperaOp(')'); return { k: 'in', e: a, q, neg }; }
        const lista = []; do lista.push(this.expr()); while (this.aceitaOp(','));
        this.esperaOp(')');
        return { k: 'in', e: a, lista, neg };
      }
      if (this.aceita('LIKE')) { const p = this.expr(); let esc = null; if (this.aceita('ESCAPE')) esc = this.expr(); return { k: 'like', e: a, p, esc, neg }; }
      const prox = this.pk();
      throw erro(4145, 'Era esperada uma condição (comparação com =, <, >, IS NULL, IN, LIKE...) próximo de ' + (prox.k === 'eof' ? 'fim do código' : "'" + prox.v + "'") + '.', 'lote', { linha: prox.linha || t.linha, origem: prox.origem });
    }
  }

  function litNum(s) {
    if (/[eE]/.test(s)) return V(T_FLOAT, Number(s));
    if (s.indexOf('.') >= 0) {
      const neg = s[0] === '-';
      const u = neg ? s.slice(1) : s;
      const [a, b] = u.split('.');
      const sc = (b || '').length;
      const ai = a.replace(/^0+/, '');
      const p = Math.max(1, ai.length + sc);
      return V(tDec(Math.max(p, sc), sc), Number(s));
    }
    const n = Number(s);
    if (n >= -2147483648 && n <= 2147483647) return V(T_INT, n);
    return V(tDec(Math.min(38, s.replace('-', '').length), 0), n);
  }
  function litStr(t) { return V(t.nchar ? tNVar(Math.max(1, t.v.length)) : tVar(Math.max(1, t.v.length)), t.v); }

  // =====================================================================
  //  ESCOPO DE LINHA E RESOLUÇÃO DE COLUNAS
  // =====================================================================
  const idxDe = cols => { const o = {}; cols.forEach((c, i) => { const k = c.nome.toLowerCase(); if (!(k in o)) o[k] = i; }); return o; };
  const metaTabela = (tab, alias) => ({ nome: tab.nome, alias, cols: tab.cols, idx: idxDe(tab.cols), tab });
  const esc = (meta, vals, pai) => ({ meta, vals, pai });

  function resolver(partes, sc) {
    const nomeCol = partes[partes.length - 1];
    const col = nomeCol.toLowerCase();
    const qual = partes.length >= 2 ? partes[partes.length - 2].toLowerCase() : null;
    let nivel = 0;
    for (let s = sc; s; s = s.pai, nivel++) {
      const meta = s.meta;
      if (qual) {
        for (let si = 0; si < meta.length; si++) {
          const m = meta[si];
          if ((m.alias ? m.alias.toLowerCase() : m.nome.toLowerCase()) === qual) {
            const ci = m.idx[col];
            if (ci === undefined) throw erro(207, "Nome de coluna '" + nomeCol + "' inválido.", 'lote');
            return { s, si, ci, nivel };
          }
        }
      } else {
        let achou = null;
        for (let si = 0; si < meta.length; si++) {
          const ci = meta[si].idx[col];
          if (ci !== undefined) {
            if (achou) throw erro(209, "Nome de coluna '" + nomeCol + "' ambíguo. Qualifique com o apelido da tabela (ex.: t." + nomeCol + ').', 'lote');
            achou = { s, si, ci, nivel };
          }
        }
        if (achou) return achou;
      }
    }
    if (qual) {
      const tabelas = [];
      for (let s = sc; s; s = s.pai) s.meta.forEach(m => tabelas.push(m));
      const porNome = tabelas.find(m => m.alias && m.nome.toLowerCase() === qual);
      const e = erro(4104, 'Não foi possível associar o identificador de várias partes "' + partes.join('.') + '".', 'lote');
      if (porNome) e.dica = 'A tabela ' + porNome.nome + ' recebeu o apelido "' + porNome.alias + '" no FROM; use ' + porNome.alias + '.' + nomeCol + '.';
      throw e;
    }
    throw erro(207, "Nome de coluna '" + nomeCol + "' inválido.", 'lote');
  }

  /** Verifica nomes de colunas sem executar (para acusar erro mesmo quando não há linhas). Não entra em subconsultas. */
  function validarCols(n, sc) {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(x => validarCols(x, sc)); return; }
    if (n.k === 'col') { resolver(n.partes, sc); return; }
    if (n.k === 'sub' || n.k === 'exists' || n.k === 'lit') return;
    for (const key in n) {
      if (key === 'q' || key === 'val' || key === 't') continue;
      const v = n[key];
      if (v && typeof v === 'object') validarCols(v, sc);
    }
  }
  function contemAgreg(n) {
    if (!n || typeof n !== 'object') return false;
    if (Array.isArray(n)) return n.some(contemAgreg);
    if (n.k === 'sub' || n.k === 'exists') return false;
    if (n.k === 'fn' && AGREG.has(n.nome) && !n.esquema) return true;
    for (const key in n) { if (key === 'q' || key === 'val' || key === 't') continue; const v = n[key]; if (v && typeof v === 'object' && contemAgreg(v)) return true; }
    return false;
  }
  function canon(n, sc) {
    return JSON.stringify(n, function (k, v) {
      if (k === 'linha' || k === 'origem' || k === 'nomeOrig') return undefined;
      if (v && typeof v === 'object' && v.k === 'col') {
        try { const r = resolver(v.partes, sc); return '#' + r.nivel + '.' + r.si + '.' + r.ci; } catch (e) { return '?' + v.partes.join('.').toLowerCase(); }
      }
      if (v && typeof v === 'object' && v.k === 'colref') return '#0.' + v.si + '.' + v.ci;
      return v;
    });
  }

  // =====================================================================
  //  EXPRESSÕES
  // =====================================================================
  function passo(ctx) {
    const r = ctx.run;
    if (++r.passos > r.limite || (r.passos % 2000 === 0 && Date.now() - r.inicio > r.tempoMax))
      throw erro(0, 'Execução interrompida: o simulador atingiu o limite de ' + (r.passos > r.limite ? 'operações' : 'tempo') + '. Verifique se há um laço WHILE que nunca termina.', 'lote', { fatal: true });
  }

  function evalE(n, sc, ctx, g) {
    if (g && n.k !== 'lit' && n.k !== 'var' && n.k !== 'gvar') {
      if (n.k === 'fn' && AGREG.has(n.nome) && !n.esquema) return agregar(n, ctx, g);
      if (g.canon.length) { const c = canon(n, sc); const i = g.canon.indexOf(c); if (i >= 0) return g.chaves[i]; }
      if (n.k === 'col' || n.k === 'colref') {
        const r = n.k === 'colref' ? { s: sc, si: n.si, ci: n.ci, nivel: 0 } : resolver(n.partes, sc);
        if (r.nivel === 0) {
          const m = r.s.meta[r.si];
          const e = erro(8120, "A coluna '" + m.nome + '.' + m.cols[r.ci].nome + "' é inválida na lista de seleção porque não está contida em uma função de agregação nem na cláusula GROUP BY.", 'lote');
          e.dica = 'Inclua a coluna no GROUP BY ou use-a dentro de uma agregação (COUNT, SUM, MAX…).';
          throw e;
        }
        const row = r.s.vals[r.si]; return row ? row[r.ci] : null;
      }
    }
    switch (n.k) {
      case 'lit': return n.val;
      case 'var': {
        const v = ctx.vars.get(n.nome.toLowerCase());
        if (!v || v.tabela) throw erroVar(n.nome, ctx, n.linha);
        return v.val;
      }
      case 'gvar': return varGlobal(n, ctx);
      case 'col': {
        if (!sc) throw erro(207, "Nome de coluna '" + n.partes[n.partes.length - 1] + "' inválido.", 'lote');
        const r = resolver(n.partes, sc);
        const row = r.s.vals ? r.s.vals[r.si] : null;
        return row ? row[r.ci] : null;
      }
      case 'colref': { const row = sc.vals[n.si]; return row ? row[n.ci] : null; }
      case 'neg': {
        const x = evalE(n.e, sc, ctx, g);
        if (x === null) return null;
        const y = ehStr(x.t) ? conv(x, T_INT) : x;
        if (!ehNum(y.t)) throw erro(8117, 'O tipo de dados de operando ' + y.t.b + ' é inválido para o operador menos.', 'lote');
        return V(y.t.b === 'bit' || y.t.b === 'tinyint' ? T_INT : y.t, -y.v || 0);
      }
      case 'bitnot': { const x = evalE(n.e, sc, ctx, g); return x === null ? null : V(T_INT, ~conv(x, T_INT).v); }
      case 'bin': {
        const a = evalE(n.a, sc, ctx, g), b = evalE(n.b, sc, ctx, g);
        if (n.op === '&' || n.op === '|' || n.op === '^') {
          if (a === null || b === null) return null;
          const x = conv(a, T_INT).v, y = conv(b, T_INT).v;
          return V(T_INT, n.op === '&' ? x & y : n.op === '|' ? x | y : x ^ y);
        }
        return aritm(n.op, a, b);
      }
      case 'cast': {
        const x = evalE(n.e, sc, ctx, g);
        let est;
        if (n.estilo) { const e = evalE(n.estilo, sc, ctx, g); est = e === null ? undefined : conv(e, T_INT).v; }
        if (n.tenta) { try { return conv(x, n.t, est); } catch (e) { if (e instanceof ErroSQL && e.num !== 529) return null; throw e; } }
        return conv(x, n.t, est);
      }
      case 'caso': {
        let escolhido = null, achou = false;
        if (n.base) {
          const b = evalE(n.base, sc, ctx, g);
          for (const w of n.whens) if (cmp(b, evalE(w.c, sc, ctx, g)) === 0) { escolhido = w.r; achou = true; break; }
        } else for (const w of n.whens) if (evalBool(w.c, sc, ctx, g) === true) { escolhido = w.r; achou = true; break; }
        if (!achou) escolhido = n.senao;
        const val = escolhido ? evalE(escolhido, sc, ctx, g) : null;
        return unificar(val, n.whens.map(w => w.r).concat(n.senao ? [n.senao] : []), sc, ctx);
      }
      case 'sub': {
        const r = consulta(n.q, ctx, sc);
        if (r.cols.length !== 1) throw erro(116, 'Somente uma expressão pode ser especificada na lista de seleção quando a subconsulta não é introduzida com EXISTS.', 'lote');
        if (r.linhas.length > 1) throw erro(512, 'A subconsulta retornou mais de 1 valor. Isso não é permitido quando a subconsulta segue um =, !=, <, <= , >, >= ou quando ela é usada como uma expressão.', 'stmt');
        return r.linhas.length ? r.linhas[0][0] : null;
      }
      case 'fn': return funcao(n, sc, ctx, g);
      case 'padrao': throw erro(102, "Sintaxe incorreta próxima a 'DEFAULT'.", 'lote');
      case 'estrela': throw erro(102, "Sintaxe incorreta próxima a '*'.", 'lote');
      case 'parte': throw erro(102, "Sintaxe incorreta próxima a '" + n.v + "'.", 'lote');
      default:
        throw erro(4145, 'Uma condição (comparação) foi usada onde se espera um valor. Para devolver um valor conforme uma condição, use CASE WHEN ... THEN ... END ou IIF.', 'lote');
    }
  }
  function erroVar(nome, ctx, linha) {
    const e = erro(137, 'É necessário declarar a variável escalar "' + nome + '".', 'lote', { linha });
    if (ctx.run.varsAnteriores.has(nome.toLowerCase())) e.dica = 'A variável foi declarada em um lote anterior: variáveis deixam de existir depois do GO.';
    return e;
  }

  /** Tipo de uma expressão sem executá-la (quando dá para saber). */
  function tipoEstatico(n, sc, ctx) {
    switch (n.k) {
      case 'lit': return n.val ? n.val.t : null;
      case 'var': { const v = ctx.vars.get(n.nome.toLowerCase()); return v && !v.tabela ? v.t : null; }
      case 'col': try { const r = resolver(n.partes, sc); return r.s.meta[r.si].cols[r.ci].t; } catch (e) { return null; }
      case 'colref': return sc.meta[n.si].cols[n.ci].t;
      case 'cast': return n.t;
      case 'fn':
        if (['GETDATE', 'GETUTCDATE'].indexOf(n.nome) >= 0) return T_DT;
        if (['COUNT', 'DATEDIFF', 'DATEPART', 'YEAR', 'MONTH', 'DAY', 'LEN', 'CHARINDEX'].indexOf(n.nome) >= 0) return T_INT;
        if (['FORMAT', 'CONCAT', 'UPPER', 'LOWER', 'LTRIM', 'RTRIM', 'TRIM', 'SUBSTRING', 'LEFT', 'RIGHT', 'REPLACE', 'DATENAME'].indexOf(n.nome) >= 0) return tVar(8000);
        if (n.nome === 'ISNULL') return tipoEstatico(n.args[0], sc, ctx);
        if (n.nome === 'EOMONTH') return T_DATA;
        return null;
      default: return null;
    }
  }
  function maiorTipo(a, b) {
    if (!a) return b; if (!b) return a;
    if (a.b === 'decimal' && b.b === 'decimal') { const s = Math.max(a.s, b.s); return tDec(Math.min(38, Math.max(a.p - a.s, b.p - b.s) + s), s); }
    if (ehStr(a) && ehStr(b)) return { b: a.b === 'nvarchar' || b.b === 'nvarchar' ? 'nvarchar' : 'varchar', n: (a.n === -1 || b.n === -1) ? -1 : Math.max(a.n || 1, b.n || 1) };
    if (a.b === 'decimal' && ehInt(b)) return RANK[a.b] >= RANK[b.b] ? tDec(Math.max(a.p, a.s + INTS[b.b][2]), a.s) : b;
    if (b.b === 'decimal' && ehInt(a)) return maiorTipo(b, a);
    return RANK[a.b] >= RANK[b.b] ? a : b;
  }
  function unificar(val, exprs, sc, ctx) {
    if (val === null) return null;
    let t = null;
    for (const e of exprs) { const te = tipoEstatico(e, sc, ctx); if (te) t = maiorTipo(t, te); }
    if (!t) return val;
    if (ehStr(t) && ehStr(val.t)) return val;
    if (RANK[t.b] > RANK[val.t.b] || (t.b === 'decimal' && val.t.b === 'decimal' && t.s > val.t.s)) return conv(val, t);
    return val;
  }

  // ---------- condições (lógica de três valores: true / false / null) ----------
  function evalBool(n, sc, ctx, g) {
    switch (n.k) {
      case 'and': { const a = evalBool(n.a, sc, ctx, g); if (a === false) return false; const b = evalBool(n.b, sc, ctx, g); if (b === false) return false; return a === null || b === null ? null : true; }
      case 'or': { const a = evalBool(n.a, sc, ctx, g); if (a === true) return true; const b = evalBool(n.b, sc, ctx, g); if (b === true) return true; return a === null || b === null ? null : false; }
      case 'not': { const a = evalBool(n.e, sc, ctx, g); return a === null ? null : !a; }
      case 'cmp': {
        const c = cmp(evalE(n.a, sc, ctx, g), evalE(n.b, sc, ctx, g));
        if (c === null) return null;
        switch (n.op) { case '=': return c === 0; case '<>': return c !== 0; case '<': return c < 0; case '>': return c > 0; case '<=': return c <= 0; case '>=': return c >= 0; }
        return null;
      }
      case 'isnull': { const v = evalE(n.e, sc, ctx, g); return n.neg ? v !== null : v === null; }
      case 'between': {
        const v = evalE(n.e, sc, ctx, g), c1 = cmp(v, evalE(n.lo, sc, ctx, g)), c2 = cmp(v, evalE(n.hi, sc, ctx, g));
        let r;
        if ((c1 !== null && c1 < 0) || (c2 !== null && c2 > 0)) r = false;
        else if (c1 === null || c2 === null) r = null;
        else r = true;
        return n.neg ? (r === null ? null : !r) : r;
      }
      case 'in': {
        const v = evalE(n.e, sc, ctx, g);
        let vals;
        if (n.q) {
          const r = consulta(n.q, ctx, sc);
          if (r.cols.length !== 1) throw erro(116, 'Somente uma expressão pode ser especificada na lista de seleção quando a subconsulta não é introduzida com EXISTS.', 'lote');
          vals = r.linhas.map(l => l[0]);
        } else vals = n.lista.map(e => evalE(e, sc, ctx, g));
        let r = false;
        if (!vals.length) r = false;
        else if (v === null) r = null;
        else {
          let temNulo = false;
          for (const x of vals) { const c = cmp(v, x); if (c === 0) { r = true; break; } if (c === null) temNulo = true; }
          if (r !== true && temNulo) r = null;
        }
        return n.neg ? (r === null ? null : !r) : r;
      }
      case 'like': {
        const v = evalE(n.e, sc, ctx, g), p = evalE(n.p, sc, ctx, g);
        if (v === null || p === null) return null;
        let esc = null;
        if (n.esc) { const e = evalE(n.esc, sc, ctx, g); esc = e ? paraTexto(e) : null; }
        const r = likeRe(paraTexto(p), esc).test(paraTexto(v));
        return n.neg ? !r : r;
      }
      case 'exists': return consulta(n.q, ctx, sc).linhas.length > 0;
      case 'atualizada': {
        if (!ctx.gat) throw erro(0, 'A função UPDATE(coluna) só pode ser usada dentro de um trigger.', 'lote');
        const t = ctx.gat.tab;
        if (idxDe(t.cols)[n.col.toLowerCase()] === undefined) throw erro(207, "Nome de coluna '" + n.col + "' inválido.", 'lote');
        return ctx.gat.evento === 'INSERT' ? true : ctx.gat.evento === 'UPDATE' ? ctx.gat.cols.has(n.col.toLowerCase()) : false;
      }
      default:
        throw erro(4145, 'Uma expressão de tipo não booliano foi especificada em um contexto em que uma condição é esperada. Ex.: em vez de IF @x, use IF @x = 1.', 'lote');
    }
  }
  const reEsc = s => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  function likeRe(p, esc) {
    let r = '^';
    for (let i = 0; i < p.length; i++) {
      const c = p[i];
      if (esc && c === esc) { r += reEsc(p[++i] || ''); continue; }
      if (c === '%') r += '[\\s\\S]*';
      else if (c === '_') r += '[\\s\\S]';
      else if (c === '[') {
        const j = p.indexOf(']', i + 1);
        if (j < 0) { r += '\\['; continue; }
        let conj = p.slice(i + 1, j);
        const neg = conj[0] === '^';
        if (neg) conj = conj.slice(1);
        r += '[' + (neg ? '^' : '') + conj.replace(/[\\\]]/g, '\\$&') + ']';
        i = j;
      } else r += reEsc(c);
    }
    return new RegExp(r + '$', 'i');
  }

  // =====================================================================
  //  CONSULTAS
  // =====================================================================
  function avaliarFrom(lista, ctx, scPai) {
    let atual = null;
    for (const item of lista) {
      const f = fonteDados(item, ctx, scPai);
      if (!atual) { atual = f; continue; }
      const linhas = [];
      for (const a of atual.linhas) for (const b of f.linhas) { linhas.push(a.concat(b)); if (linhas.length % 500 === 0) passo(ctx); }
      atual = { meta: atual.meta.concat(f.meta), linhas };
    }
    const vistos = new Set();
    atual.meta.forEach(m => {
      const k = (m.alias || m.nome).toLowerCase();
      if (vistos.has(k)) throw erro(1013, 'Os objetos "' + m.nome + '" e "' + m.nome + '" na cláusula FROM têm os mesmos nomes expostos. Use nomes de correlação (apelidos) para distingui-los.', 'lote');
      vistos.add(k);
    });
    return atual;
  }
  function fonteDados(n, ctx, scPai) {
    if (n.k === 'join') {
      const L = fonteDados(n.l, ctx, scPai), R = fonteDados(n.r, ctx, scPai);
      const meta = L.meta.concat(R.meta);
      const nulosL = L.meta.map(() => null), nulosR = R.meta.map(() => null);
      if (n.on) validarCols(n.on, esc(meta, null, scPai));
      const linhas = [];
      const usadosR = new Set();
      for (const a of L.linhas) {
        let casou = false;
        for (let j = 0; j < R.linhas.length; j++) {
          const comb = a.concat(R.linhas[j]);
          passo(ctx);
          if (n.tipo === 'CROSS' || evalBool(n.on, esc(meta, comb, scPai), ctx) === true) { linhas.push(comb); casou = true; usadosR.add(j); }
        }
        if (!casou && (n.tipo === 'LEFT' || n.tipo === 'FULL')) linhas.push(a.concat(nulosR));
      }
      if (n.tipo === 'RIGHT' || n.tipo === 'FULL') R.linhas.forEach((b, j) => { if (!usadosR.has(j)) linhas.push(nulosL.concat(b)); });
      return { meta, linhas };
    }
    if (n.k === 'derivada') {
      const r = consulta(n.q, ctx, null);
      const cols = r.cols.map((c, i) => {
        const nome = n.cols ? n.cols[i] : c.nome;
        if (!nome) throw erro(8155, 'Nenhum nome de coluna foi especificado para a coluna ' + (i + 1) + " de '" + n.alias + "'. Dê um apelido à coluna (AS nome).", 'lote');
        return { nome, t: c.t };
      });
      if (n.cols && n.cols.length !== r.cols.length) throw erro(8158, "'" + n.alias + "' tem mais ou menos colunas do que as especificadas na lista de colunas.", 'lote');
      return { meta: [{ nome: n.alias, alias: n.alias, cols, idx: idxDe(cols) }], linhas: r.linhas.map(l => [l]) };
    }
    if (n.k === 'tvf') {
      const f = ctx.db.funcoes.get(n.nome.toLowerCase());
      if (!f || !f.tabela) throw erro(208, "Nome de objeto '" + n.nome + "' inválido.", 'lote');
      const fctx = ctxFuncao(f, n.args.map(a => evalE(a, scPai, ctx)), ctx);
      const r = consulta(f.q, fctx, null);
      const cols = r.cols.map(c => ({ nome: c.nome, t: c.t }));
      return { meta: [{ nome: f.nome, alias: n.alias, cols, idx: idxDe(cols) }], linhas: r.linhas.map(l => [l]) };
    }
    const k = n.nome.toLowerCase();
    const view = ctx.db.views.get(k);
    if (view && !k.startsWith('@')) {
      if (ctx.nivel + 1 > 32) throw erro(217, 'Nível máximo de aninhamento excedido (limite 32).', 'lote');
      const r = consulta(view.q, Object.assign({}, ctx, { nivel: ctx.nivel + 1, vars: new Map(), gat: null }), null);
      const cols = r.cols.map((c, i) => ({ nome: view.cols ? view.cols[i] : c.nome, t: c.t }));
      return { meta: [{ nome: view.nome, alias: n.alias, cols, idx: idxDe(cols) }], linhas: r.linhas.map(l => [l]) };
    }
    const tab = obterTabela(n.nome, ctx, false);
    return { meta: [metaTabela(tab, n.alias)], linhas: tab.linhas.map(r => [r]) };
  }

  function expandirItens(itens, meta) {
    const out = [];
    for (const it of itens) {
      if (it.estrela) {
        if (!meta.length) throw erro(263, 'É necessário especificar a tabela da qual selecionar.', 'lote');
        let achou = false;
        meta.forEach((m, si) => {
          if (it.tab && (m.alias || m.nome).toLowerCase() !== it.tab.toLowerCase()) return;
          achou = true;
          m.cols.forEach((c, ci) => out.push({ e: { k: 'colref', si, ci }, nome: c.nome, t: c.t }));
        });
        if (!achou) throw erro(4104, 'Não foi possível associar o identificador de várias partes "' + it.tab + '.*".', 'lote');
      } else if (it.atrib) out.push({ e: it.e, nome: '', atrib: it.atrib, op: it.op });
      else out.push({ e: it.e, nome: it.alias !== null && it.alias !== undefined ? it.alias : (it.e.k === 'col' ? it.e.partes[it.e.partes.length - 1] : '') });
    }
    return out;
  }

  function consulta(q, ctx, scPai) {
    if (!q.uniao || !q.uniao.length) return consultaSimples(q.corpo, ctx, scPai, q);
    let res = consultaSimples(q.corpo, ctx, scPai, null);
    for (const u of q.uniao) {
      const r2 = consultaSimples(u.q, ctx, scPai, null);
      if (r2.cols.length !== res.cols.length) throw erro(205, 'Todas as consultas combinadas usando um operador UNION, INTERSECT ou EXCEPT devem ter um número igual de expressões nas listas de destino.', 'lote');
      const chaveL = l => l.map(chave).join('\u0001');
      let linhas;
      if (u.op === 'UNION') { linhas = res.linhas.concat(r2.linhas); if (!u.all) linhas = distintas(linhas); }
      else {
        const s2 = new Set(r2.linhas.map(chaveL));
        linhas = distintas(res.linhas).filter(l => (u.op === 'INTERSECT') === s2.has(chaveL(l)));
      }
      res = { cols: res.cols.map((c, i) => ({ nome: c.nome, t: maiorTipo(c.t, r2.cols[i].t) })), linhas };
    }
    if (q.ordem) {
      const chaves = q.ordem.map(o => {
        if (o.e.k === 'lit' && o.e.val && ehInt(o.e.val.t)) return o.e.val.v - 1;
        if (o.e.k === 'col' && o.e.partes.length === 1) { const i = res.cols.findIndex(c => c.nome.toLowerCase() === o.e.partes[0].toLowerCase()); if (i >= 0) return i; }
        throw erro(104, 'Os itens ORDER BY devem aparecer na lista de seleção se a instrução contiver um operador UNION, INTERSECT ou EXCEPT.', 'lote');
      });
      const ord = res.linhas.map((l, i) => ({ l, i }));
      ord.sort((a, b) => { for (let j = 0; j < chaves.length; j++) { const c = cmpOrdem(a.l[chaves[j]], b.l[chaves[j]]); if (c) return q.ordem[j].desc ? -c : c; } return a.i - b.i; });
      res.linhas = ord.map(o => o.l);
    }
    return res;
  }
  function distintas(linhas) {
    const vistos = new Set(), out = [];
    for (const l of linhas) { const k = l.map(chave).join('\u0001'); if (!vistos.has(k)) { vistos.add(k); out.push(l); } }
    return out;
  }
  function cmpOrdem(a, b) {
    if (a === null && b === null) return 0;
    if (a === null) return -1;
    if (b === null) return 1;
    return cmp(a, b) || 0;
  }

  function consultaSimples(spec, ctx, scPai, qOrdem) {
    passo(ctx);
    const fontes = spec.from ? avaliarFrom(spec.from, ctx, scPai) : { meta: [], linhas: [[]] };
    const sc0 = esc(fontes.meta, null, scPai);
    const itens = expandirItens(spec.itens, fontes.meta);
    itens.forEach(it => validarCols(it.e, sc0));
    if (spec.where) { validarCols(spec.where, sc0); if (contemAgreg(spec.where)) throw erro(147, 'Uma agregação não pode aparecer na cláusula WHERE, a menos que esteja em uma subconsulta contida em uma cláusula HAVING ou em uma lista de seleção. Para filtrar grupos, use HAVING.', 'lote'); }
    if (spec.grupo) { validarCols(spec.grupo, sc0); if (spec.grupo.some(contemAgreg)) throw erro(144, 'Não é possível usar uma agregação ou uma subconsulta em uma expressão usada para a lista GROUP BY de uma cláusula GROUP BY.', 'lote'); }
    if (spec.having) validarCols(spec.having, sc0);

    let linhas = fontes.linhas;
    if (spec.where) linhas = linhas.filter(r => { passo(ctx); return evalBool(spec.where, esc(fontes.meta, r, scPai), ctx) === true; });

    const ordem = qOrdem && qOrdem.ordem;
    const agrupado = !!spec.grupo || itens.some(i => contemAgreg(i.e)) || !!spec.having || (ordem && ordem.some(o => contemAgreg(o.e)));
    let saida = [];
    if (agrupado) {
      const canonG = (spec.grupo || []).map(e => canon(e, sc0));
      const grupos = new Map();
      if (!spec.grupo) grupos.set('', { linhas: [], chaves: [] });
      for (const r of linhas) {
        const sc = esc(fontes.meta, r, scPai);
        let chaves = [], k = '';
        if (spec.grupo) { chaves = spec.grupo.map(e => evalE(e, sc, ctx)); k = chaves.map(chave).join('\u0001'); }
        let gr = grupos.get(k);
        if (!gr) { gr = { linhas: [], chaves }; grupos.set(k, gr); }
        gr.linhas.push(sc);
      }
      for (const gr of grupos.values()) {
        passo(ctx);
        const g = { linhas: gr.linhas, chaves: gr.chaves, canon: canonG };
        const sc = gr.linhas[0] || esc(fontes.meta, fontes.meta.map(() => null), scPai);
        if (spec.having && evalBool(spec.having, sc, ctx, g) !== true) continue;
        saida.push({ vals: itens.map(it => evalE(it.e, sc, ctx, g)), sc, g });
      }
    } else {
      for (const r of linhas) {
        passo(ctx);
        const sc = esc(fontes.meta, r, scPai);
        saida.push({ vals: itens.map(it => evalE(it.e, sc, ctx)), sc });
      }
    }
    if (spec.distinct) {
      const vistos = new Set();
      saida = saida.filter(s => { const k = s.vals.map(chave).join('\u0001'); if (vistos.has(k)) return false; vistos.add(k); return true; });
    }
    if (ordem) {
      const plano = ordem.map(o => {
        if (o.e.k === 'lit' && o.e.val && ehInt(o.e.val.t)) {
          const i = o.e.val.v - 1;
          if (i < 0 || i >= itens.length) throw erro(108, 'O número de posição ORDER BY ' + o.e.val.v + ' está fora do intervalo do número de itens na lista de seleção.', 'lote');
          return { i };
        }
        if (o.e.k === 'col' && o.e.partes.length === 1) {
          const i = itens.findIndex(it => it.nome && it.nome.toLowerCase() === o.e.partes[0].toLowerCase());
          if (i >= 0) return { i };
        }
        if (spec.distinct) {
          const c = canon(o.e, sc0);
          const i = itens.findIndex(it => canon(it.e, sc0) === c);
          if (i < 0) throw erro(145, 'Os itens ORDER BY devem aparecer na lista de seleção se SELECT DISTINCT for especificado.', 'lote');
          return { i };
        }
        return { e: o.e };
      });
      const chaves = saida.map((s, idx) => ({ s, idx, k: plano.map(p => p.i !== undefined ? s.vals[p.i] : evalE(p.e, s.sc, ctx, s.g)) }));
      chaves.sort((a, b) => { for (let j = 0; j < plano.length; j++) { const c = cmpOrdem(a.k[j], b.k[j]); if (c) return ordem[j].desc ? -c : c; } return a.idx - b.idx; });
      saida = chaves.map(c => c.s);
      if (qOrdem.offset) {
        const off = conv(evalE(qOrdem.offset, null, ctx), T_INT).v;
        const fet = qOrdem.fetch ? conv(evalE(qOrdem.fetch, null, ctx), T_INT).v : Infinity;
        saida = saida.slice(off, off + fet);
      }
    }
    if (spec.top) {
      let n = evalE(spec.top.e, null, ctx);
      n = n === null ? 0 : spec.top.pct ? Math.ceil(saida.length * conv(n, T_FLOAT).v / 100) : conv(n, T_BIG).v;
      saida = saida.slice(0, Math.max(0, n));
    }
    const cols = itens.map((it, i) => {
      let t = it.t || tipoEstatico(it.e, sc0, ctx);
      if (!t) { const s = saida.find(x => x.vals[i] !== null); t = s ? s.vals[i].t : T_INT; }
      return { nome: it.nome, t };
    });
    return { cols, linhas: saida.map(s => s.vals), itens };
  }

  // =====================================================================
  //  AGREGAÇÕES
  // =====================================================================
  function agregar(n, ctx, g) {
    const N = n.nome;
    if (n.args.some(contemAgreg)) throw erro(130, 'Não é possível executar uma função de agregação em uma expressão que contém uma agregação ou subconsulta.', 'lote');
    const arg = n.args[0];
    if (!arg) throw erro(174, 'A função ' + N.toLowerCase() + ' requer 1 argumento(s).', 'lote');
    if (N === 'COUNT' || N === 'COUNT_BIG') {
      if (arg.k === 'estrela') return V(N === 'COUNT' ? T_INT : T_BIG, g.linhas.length);
      let c = 0;
      const vistos = n.distinct ? new Set() : null;
      for (const r of g.linhas) {
        const v = evalE(arg, r, ctx);
        if (v === null) { ctx.run.avisoNulo = true; continue; }
        if (vistos) { const k = chave(v); if (vistos.has(k)) continue; vistos.add(k); }
        c++;
      }
      return V(N === 'COUNT' ? T_INT : T_BIG, c);
    }
    let vals = [];
    const vistos = n.distinct ? new Set() : null;
    for (const r of g.linhas) {
      const v = evalE(arg, r, ctx);
      if (v === null) { ctx.run.avisoNulo = true; continue; }
      if (vistos) { const k = chave(v); if (vistos.has(k)) continue; vistos.add(k); }
      vals.push(v);
    }
    if (N === 'STRING_AGG') {
      const sep = n.args[1] ? evalE(n.args[1], g.linhas[0] || null, ctx) : null;
      if (!vals.length) return null;
      return V(tVar(8000), vals.map(v => paraTexto(v)).join(sep ? paraTexto(sep) : ''));
    }
    const t0 = tipoEstatico(arg, g.linhas[0] || { meta: [], vals: null }, ctx) || (vals[0] && vals[0].t);
    if ((N === 'SUM' || N === 'AVG') && t0 && !ehNum(t0)) throw erro(8117, 'O tipo de dados de operando ' + t0.b + ' é inválido para o operador ' + N.toLowerCase() + '.', 'lote');
    if (!vals.length) return null;
    if (N === 'MIN' || N === 'MAX') {
      let m = vals[0];
      for (const v of vals) { const c = cmp(v, m); if (N === 'MIN' ? c < 0 : c > 0) m = v; }
      return m;
    }
    let t = vals[0].t;
    vals.forEach(v => { t = maiorTipo(t, v.t); });
    if (ehStr(t)) throw erro(8117, 'O tipo de dados de operando ' + t.b + ' é inválido para o operador ' + N.toLowerCase() + '.', 'lote');
    let soma = 0;
    vals.forEach(v => { soma += conv(v, t.b === 'decimal' ? T_FLOAT : t).v; });
    if (N === 'SUM') {
      if (ehInt(t)) {
        const tt = t.b === 'bigint' ? T_BIG : T_INT;
        if (soma > INTS[tt.b][1] || soma < INTS[tt.b][0]) throw erro(8115, 'Erro de estouro aritmético ao converter expression no tipo de dados ' + tt.b + '.', 'stmt');
        return V(tt, soma);
      }
      if (t.b === 'decimal') return V(tDec(38, t.s), arred(soma, t.s));
      if (t.b === 'money') return V(t, arred(soma, 4));
      return V(T_FLOAT, soma);
    }
    // AVG
    if (ehInt(t)) return V(t.b === 'bigint' ? T_BIG : T_INT, Math.trunc(soma / vals.length));
    if (t.b === 'decimal') { const s = Math.max(t.s, 6); return V(tDec(38, s), arred(soma / vals.length, s)); }
    if (t.b === 'money') return V(t, arred(soma / vals.length, 4));
    return V(T_FLOAT, soma / vals.length);
  }

  // =====================================================================
  //  FUNÇÕES
  // =====================================================================
  const PARTES = { YEAR: 'y', YY: 'y', YYYY: 'y', QUARTER: 'q', QQ: 'q', Q: 'q', MONTH: 'm', MM: 'm', M: 'm', DAYOFYEAR: 'dy', DY: 'dy', Y: 'dy', DAY: 'd', DD: 'd', D: 'd',
    WEEK: 'wk', WK: 'wk', WW: 'wk', WEEKDAY: 'dw', DW: 'dw', W: 'dw', HOUR: 'h', HH: 'h', MINUTE: 'mi', MI: 'mi', N: 'mi', SECOND: 's', SS: 's', S: 's',
    MILLISECOND: 'ms', MS: 'ms', ISO_WEEK: 'isowk', ISOWK: 'isowk', ISOWW: 'isowk' };
  const NOME_PARTE = { y: 'year', q: 'quarter', m: 'month', dy: 'dayofyear', d: 'day', wk: 'week', dw: 'weekday', h: 'hour', mi: 'minute', s: 'second', ms: 'millisecond', isowk: 'iso_week' };
  function parteData(a, fn) {
    const p = PARTES[a.v];
    if (!p) throw erro(155, "'" + a.v.toLowerCase() + "' não é uma opção de " + fn.toLowerCase() + ' reconhecida. Use, por exemplo, DAY, MONTH, YEAR, HOUR, MINUTE.', 'lote');
    return p;
  }
  function comoData(x, fn) {
    if (x === null) return null;
    if (ehData(x.t)) return x;
    if (x.t.b === 'time') return V(T_DT, BASE_1900 + x.v);
    if (ehStr(x.t)) return conv(x, T_DT);
    if (ehInt(x.t)) return conv(x, T_DT);
    throw erro(8116, 'O tipo de dados de argumento ' + x.t.b + ' é inválido para o argumento de data da função ' + fn.toLowerCase() + '.', 'lote');
  }
  function somaMeses(ms, k) {
    const p = partes(ms);
    const total = p.y * 12 + (p.m - 1) + k;
    const y = Math.floor(total / 12), m = total - y * 12 + 1;
    return dtMs(y, m, Math.min(p.d, diasNoMes(y, m)), p.h, p.mi, p.s, p.ms);
  }
  const diasEpoca = ms => Math.floor(ms / DIA);
  function datepart(p, ms) {
    const q = partes(ms);
    switch (p) {
      case 'y': return q.y; case 'q': return Math.floor((q.m - 1) / 3) + 1; case 'm': return q.m;
      case 'dy': return diasEpoca(ms) - diasEpoca(dtMs(q.y, 1, 1)) + 1;
      case 'd': return q.d;
      case 'wk': { const jan1 = new Date(dtMs(q.y, 1, 1)).getUTCDay(); return Math.floor((datepart('dy', ms) - 1 + jan1) / 7) + 1; }
      case 'dw': return q.dw + 1;
      case 'h': return q.h; case 'mi': return q.mi; case 's': return q.s; case 'ms': return q.ms;
      case 'isowk': { const d = new Date(Date.UTC(q.y, q.m - 1, q.d)); const dia = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - dia + 3); const pri = new Date(Date.UTC(d.getUTCFullYear(), 0, 4)); return 1 + Math.round(((d - pri) / DIA - 3 + ((pri.getUTCDay() + 6) % 7)) / 7); }
    }
    return 0;
  }

  // ---------- FORMAT (.NET) ----------
  const CULTURAS = {
    'pt-br': { dec: ',', grp: '.', meses: ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'],
      mesesAbr: ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'],
      dias: ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'], diasAbr: ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'],
      am: '', pm: '', d: 'dd/MM/yyyy', D: "dddd, d 'de' MMMM 'de' yyyy", t: 'HH:mm', T: 'HH:mm:ss', M: "d 'de' MMMM", Y: "MMMM 'de' yyyy", moeda: s => 'R$ ' + s, pct: s => s + '%' },
    'en-us': { dec: '.', grp: ',', meses: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
      mesesAbr: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
      dias: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], diasAbr: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
      am: 'AM', pm: 'PM', d: 'M/d/yyyy', D: 'dddd, MMMM d, yyyy', t: 'h:mm tt', T: 'h:mm:ss tt', M: 'MMMM d', Y: 'MMMM yyyy', moeda: s => '$' + s, pct: s => s + '%' }
  };
  CULTURAS['en-gb'] = Object.assign({}, CULTURAS['en-us'], { d: 'dd/MM/yyyy', D: 'dd MMMM yyyy', t: 'HH:mm', T: 'HH:mm:ss', moeda: s => '£' + s, am: 'am', pm: 'pm' });
  CULTURAS['pt-pt'] = Object.assign({}, CULTURAS['pt-br'], { grp: ' ', moeda: s => s + ' €' });
  CULTURAS['es-es'] = Object.assign({}, CULTURAS['pt-br'], { meses: ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'], moeda: s => s + ' €' });
  function cultura(nome) {
    if (nome === undefined || nome === null) return CULTURAS['pt-br'];
    const k = String(nome).toLowerCase();
    if (CULTURAS[k]) return CULTURAS[k];
    if (k === 'pt') return CULTURAS['pt-br']; if (k === 'en' || k === 'invariant' || k === '') return CULTURAS['en-us'];
    throw erro(9818, "O argumento de cultura '" + nome + "' fornecido para a função format não é válido.", 'stmt');
  }
  function fmtDataNet(ms, f, c) {
    if (f.length === 1) {
      const std = { d: c.d, D: c.D, t: c.t, T: c.T, g: c.d + ' ' + c.t, G: c.d + ' ' + c.T, f: c.D + ' ' + c.t, F: c.D + ' ' + c.T, M: c.M, m: c.M, Y: c.Y, y: c.Y, s: "yyyy'-'MM'-'dd'T'HH':'mm':'ss", o: "yyyy'-'MM'-'dd'T'HH':'mm':'ss'.'fffffff", O: "yyyy'-'MM'-'dd'T'HH':'mm':'ss'.'fffffff" };
      if (!std[f]) return null;
      f = std[f];
    }
    if (f[0] === '%' && f.length === 2) f = f.slice(1);
    const p = partes(ms);
    const h12 = p.h % 12 === 0 ? 12 : p.h % 12;
    return f.replace(/dddd|ddd|dd|d|MMMM|MMM|MM|M|yyyy|yyy|yy|y|HH|H|hh|h|mm|m|ss|s|fffffff|ffffff|fffff|ffff|fff|ff|f|tt|t|'[^']*'|"[^"]*"|\\.|%/g, tk => {
      switch (tk) {
        case 'dddd': return c.dias[p.dw]; case 'ddd': return c.diasAbr[p.dw]; case 'dd': return p2(p.d); case 'd': return String(p.d);
        case 'MMMM': return c.meses[p.m - 1]; case 'MMM': return c.mesesAbr[p.m - 1]; case 'MM': return p2(p.m); case 'M': return String(p.m);
        case 'yyyy': return p4(p.y); case 'yyy': return String(p.y).padStart(3, '0'); case 'yy': return p2(p.y % 100); case 'y': return String(p.y % 100);
        case 'HH': return p2(p.h); case 'H': return String(p.h); case 'hh': return p2(h12); case 'h': return String(h12);
        case 'mm': return p2(p.mi); case 'm': return String(p.mi); case 'ss': return p2(p.s); case 's': return String(p.s);
        case 'tt': return p.h < 12 ? c.am : c.pm; case 't': return (p.h < 12 ? c.am : c.pm).slice(0, 1);
        case '%': return '';
        default:
          if (tk[0] === 'f') return (p3(p.ms) + '0000').slice(0, tk.length);
          if (tk[0] === "'" || tk[0] === '"') return tk.slice(1, -1);
          if (tk[0] === '\\') return tk.slice(1);
          return tk;
      }
    });
  }
  const agrupar3 = (s, sep) => s.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
  function fmtNumNet(v, f, c, t) {
    const m = /^([NnFfCcPpDdGgXxEe])(\d{0,2})$/.exec(f);
    if (m) {
      const L = m[1].toUpperCase(), d = m[2] === '' ? null : Number(m[2]);
      const fixo = (x, casas, grupo) => { const s = Math.abs(arred(x, casas)).toFixed(casas); let [i, fr] = s.split('.'); if (grupo) i = agrupar3(i, c.grp); return (x < 0 && Number(s) !== 0 ? '-' : '') + i + (fr ? c.dec + fr : ''); };
      switch (L) {
        case 'N': return fixo(v, d === null ? 2 : d, true);
        case 'F': return fixo(v, d === null ? 2 : d, false);
        case 'C': { const s = fixo(Math.abs(v), d === null ? 2 : d, true); return (v < 0 ? '-' : '') + c.moeda(s); }
        case 'P': return c.pct(fixo(v * 100, d === null ? 2 : d, true));
        case 'D': if (!ehInt(t)) return null; return (v < 0 ? '-' : '') + String(Math.abs(v)).padStart(d || 0, '0');
        case 'X': if (!ehInt(t)) return null; { const s = (v >>> 0).toString(16); return (m[1] === 'X' ? s.toUpperCase() : s).padStart(d || 0, '0'); }
        case 'E': { const s = v.toExponential(d === null ? 6 : d).replace('.', c.dec); return s.replace(/e([+-])(\d+)$/, (_, sg, ex) => (m[1] === 'E' ? 'E' : 'e') + sg + ex.padStart(3, '0')); }
        case 'G': { const s = d ? Number(v.toPrecision(d)).toString() : (t.b === 'decimal' ? fmtDec(v, t.s) : String(v)); return s.replace('.', c.dec); }
      }
    }
    // formato personalizado: 0 # , . % e literais
    const secoes = f.split(';');
    let fmt = secoes[0], neg = v < 0;
    if (neg && secoes[1]) { fmt = secoes[1]; neg = false; }
    let x = Math.abs(v);
    const limpo = fmt.replace(/'[^']*'|"[^"]*"|\\./g, s => '\u0000'.repeat(s.length));
    if (limpo.indexOf('%') >= 0) x *= 100;
    const ini = limpo.search(/[0#.,]/);
    if (ini < 0) return fmt.replace(/'([^']*)'|"([^"]*)"|\\(.)/g, (_, a, b, c2) => a || b || c2);
    let fim = ini;
    for (let i = ini; i < limpo.length; i++) if ('0#.,'.indexOf(limpo[i]) >= 0) fim = i;
    const desl = s => s.replace(/'([^']*)'|"([^"]*)"|\\(.)/g, (_, a, b, c2) => (a !== undefined ? a : b !== undefined ? b : c2));
    const pre = desl(fmt.slice(0, ini)), suf = desl(fmt.slice(fim + 1));
    const nucleo = limpo.slice(ini, fim + 1);
    const [pi, pf = ''] = nucleo.split('.');
    const grupo = /[0#],+[0#]/.test(pi);
    const minInt = (pi.match(/0/g) || []).length;
    const maxFr = (pf.match(/[0#]/g) || []).length;
    const minFr = (pf.match(/^0*/) || [''])[0].length;
    let s = arred(x, maxFr).toFixed(maxFr);
    let [ip, fp = ''] = s.split('.');
    while (fp.length > minFr && fp.endsWith('0')) fp = fp.slice(0, -1);
    if (ip === '0' && minInt === 0) ip = '';
    ip = ip.padStart(minInt, '0');
    if (grupo) ip = agrupar3(ip, c.grp);
    return (neg && Number(s) !== 0 ? '-' : '') + pre + ip + (fp ? c.dec + fp : '') + suf;
  }

  function nArgs(n, min, max) {
    const k = n.args.length;
    if (k < min || k > (max === undefined ? min : max)) {
      const req = max === undefined || max === min ? min : min + ' a ' + max;
      throw erro(174, 'A função ' + n.nome.toLowerCase() + ' requer ' + req + ' argumento(s).', 'lote');
    }
  }
  const textoDe = x => (x === null ? null : paraTexto(x));
  const tStr = s => V(tVar(Math.max(1, Math.min(8000, s.length))), s);

  function funcao(n, sc, ctx, g) {
    const N = n.nome;
    if (n.esquema) {
      const f = ctx.db.funcoes.get(n.nomeOrig.toLowerCase());
      if (!f || f.tabela) throw erro(4121, 'Não é possível localizar a coluna "' + n.esquema + '" ou a função definida pelo usuário ou a agregação "' + n.esquema + '.' + n.nomeOrig + '", ou o nome é ambíguo.', 'lote');
      return chamarUDF(f, n.args.map(a => (a.k === 'padrao' ? PADRAO : evalE(a, sc, ctx, g))), ctx);
    }
    if (AGREG.has(N)) throw erro(147, 'Uma agregação (' + N + ') não pode aparecer aqui (WHERE, ON, SET ou VALUES). Para usar agregações, faça um SELECT … ou uma subconsulta: (SELECT ' + N + '(...) FROM ...).', 'lote');
    const A = i => evalE(n.args[i], sc, ctx, g);
    const todos = () => n.args.map((a, i) => A(i));
    switch (N) {
      // ----- datas
      case 'GETDATE': case 'SYSDATETIME': case 'GETUTCDATE': case 'SYSUTCDATETIME': nArgs(n, 0);
        { let ms = ctx.run.agora(); if (N === 'GETUTCDATE' || N === 'SYSUTCDATETIME') ms += new Date().getTimezoneOffset() * 60000; return V(N.startsWith('SYS') ? T_DT2 : T_DT, ms); }
      case 'DATEADD': {
        nArgs(n, 3);
        const p = parteData(n.args[0], N);
        const k = A(1), d0 = A(2);
        if (k === null || d0 === null) return null;
        const d = comoData(d0, N);
        const q = Math.trunc(conv(k, T_FLOAT).v);
        if (d.t.b === 'date' && ['h', 'mi', 's', 'ms'].indexOf(p) >= 0) throw erro(9810, 'A parte de data ' + NOME_PARTE[p] + ' não é compatível com o tipo de dados date.', 'lote');
        let ms = d.v;
        switch (p) {
          case 'y': ms = somaMeses(ms, 12 * q); break; case 'q': ms = somaMeses(ms, 3 * q); break; case 'm': ms = somaMeses(ms, q); break;
          case 'dy': case 'd': case 'dw': ms += q * DIA; break; case 'wk': ms += 7 * q * DIA; break;
          case 'h': ms += q * 3600000; break; case 'mi': ms += q * 60000; break; case 's': ms += q * 1000; break; case 'ms': ms += q; break;
          default: throw erro(9810, 'A parte de data ' + NOME_PARTE[p] + ' não é suportada pela função dateadd.', 'lote');
        }
        return V(d.t, ms);
      }
      case 'DATEDIFF': case 'DATEDIFF_BIG': {
        nArgs(n, 3);
        const p = parteData(n.args[0], N);
        const a0 = A(1), b0 = A(2);
        if (a0 === null || b0 === null) return null;
        const a = comoData(a0, N).v, b = comoData(b0, N).v;
        const pa = partes(a), pb = partes(b);
        let r;
        switch (p) {
          case 'y': r = pb.y - pa.y; break;
          case 'q': r = (pb.y * 4 + Math.floor((pb.m - 1) / 3)) - (pa.y * 4 + Math.floor((pa.m - 1) / 3)); break;
          case 'm': r = (pb.y * 12 + pb.m) - (pa.y * 12 + pa.m); break;
          case 'dy': case 'd': case 'dw': r = diasEpoca(b) - diasEpoca(a); break;
          case 'wk': r = Math.floor((diasEpoca(b) + 4) / 7) - Math.floor((diasEpoca(a) + 4) / 7); break;
          case 'h': r = Math.floor(b / 3600000) - Math.floor(a / 3600000); break;
          case 'mi': r = Math.floor(b / 60000) - Math.floor(a / 60000); break;
          case 's': r = Math.floor(b / 1000) - Math.floor(a / 1000); break;
          case 'ms': r = b - a; break;
          default: throw erro(9810, 'A parte de data ' + NOME_PARTE[p] + ' não é suportada pela função datediff.', 'lote');
        }
        return V(N === 'DATEDIFF' ? T_INT : T_BIG, r);
      }
      case 'DATEPART': case 'DATENAME': {
        nArgs(n, 2);
        const p = parteData(n.args[0], N);
        const d0 = A(1);
        if (d0 === null) return null;
        const d = comoData(d0, N);
        if (d.t.b === 'date' && ['h', 'mi', 's', 'ms'].indexOf(p) >= 0) throw erro(9810, 'A parte de data ' + NOME_PARTE[p] + ' não é compatível com o tipo de dados date.', 'lote');
        const v = datepart(p, d.v);
        if (N === 'DATEPART') return V(T_INT, v);
        if (p === 'm') return tStr(MES_PT[v - 1]);
        if (p === 'dw') return tStr(DIA_PT[v - 1]);
        return tStr(String(v));
      }
      case 'YEAR': case 'MONTH': case 'DAY': {
        nArgs(n, 1);
        const d0 = A(0); if (d0 === null) return null;
        return V(T_INT, datepart(N === 'YEAR' ? 'y' : N === 'MONTH' ? 'm' : 'd', comoData(d0, N).v));
      }
      case 'EOMONTH': {
        nArgs(n, 1, 2);
        const d0 = A(0); if (d0 === null) return null;
        let ms = soData(comoData(d0, N).v);
        if (n.args[1]) { const k = A(1); if (k === null) return null; ms = somaMeses(ms, conv(k, T_INT).v); }
        const p = partes(ms);
        return V(T_DATA, dtMs(p.y, p.m, diasNoMes(p.y, p.m)));
      }
      case 'DATEFROMPARTS': {
        nArgs(n, 3);
        const [y, m, d] = todos();
        if (y === null || m === null || d === null) return null;
        const Y = conv(y, T_INT).v, M = conv(m, T_INT).v, D = conv(d, T_INT).v;
        if (M < 1 || M > 12 || D < 1 || D > diasNoMes(Y, M)) throw erro(289, 'Não é possível construir o tipo de dados date, alguns dos argumentos têm valores que não são válidos.', 'stmt');
        return V(T_DATA, dtMs(Y, M, D));
      }
      case 'ISDATE': { nArgs(n, 1); const x = A(0); if (x === null) return V(T_INT, 0); if (ehData(x.t)) return V(T_INT, 1); return V(T_INT, ehStr(x.t) && lerData(x.v) ? 1 : 0); }
      case 'FORMAT': {
        nArgs(n, 2, 3);
        const x = A(0), f = A(1);
        if (x === null || f === null) return null;
        const c = n.args[2] ? cultura(textoDe(A(2))) : cultura();
        let r;
        if (ehData(x.t) || x.t.b === 'time') r = fmtDataNet(x.v, paraTexto(f), c);
        else if (ehNum(x.t)) r = fmtNumNet(x.v, paraTexto(f), c, x.t);
        else throw erro(8116, 'O tipo de dados de argumento ' + x.t.b + ' é inválido para o argumento 1 da função format.', 'lote');
        return r === null ? null : V(tNVar(4000), r);
      }
      // ----- texto
      case 'LEN': { nArgs(n, 1); const x = A(0); return x === null ? null : V(T_INT, paraTexto(x).replace(/ +$/, '').length); }
      case 'DATALENGTH': { nArgs(n, 1); const x = A(0); return x === null ? null : V(T_INT, ehStr(x.t) ? x.v.length * (x.t.b[0] === 'n' ? 2 : 1) : 4); }
      case 'UPPER': case 'LOWER': { nArgs(n, 1); const x = A(0); if (x === null) return null; const s = paraTexto(x); return V(ehStr(x.t) ? x.t : tVar(s.length), N === 'UPPER' ? s.toUpperCase() : s.toLowerCase()); }
      case 'LTRIM': case 'RTRIM': case 'TRIM': { nArgs(n, 1); const x = A(0); if (x === null) return null; const s = paraTexto(x); return V(ehStr(x.t) ? x.t : tVar(s.length), N === 'LTRIM' ? s.replace(/^ +/, '') : N === 'RTRIM' ? s.replace(/ +$/, '') : s.trim()); }
      case 'SUBSTRING': {
        nArgs(n, 3);
        const [x, i0, l0] = todos();
        if (x === null || i0 === null || l0 === null) return null;
        const s = paraTexto(x), i = conv(i0, T_INT).v, l = conv(l0, T_INT).v;
        if (l < 0) throw erro(537, 'Parâmetro de comprimento inválido passado para a função substring.', 'stmt');
        const ini = Math.max(i, 1), fim = i + l;
        return V(ehStr(x.t) ? x.t : tVar(s.length), fim <= ini ? '' : s.slice(ini - 1, fim - 1));
      }
      case 'LEFT': case 'RIGHT': {
        nArgs(n, 2);
        const x = A(0), k0 = A(1);
        if (x === null || k0 === null) return null;
        const s = paraTexto(x), k = conv(k0, T_INT).v;
        if (k < 0) throw erro(536, 'Parâmetro de comprimento inválido passado para a função ' + N.toLowerCase() + '.', 'stmt');
        return V(ehStr(x.t) ? x.t : tVar(s.length), N === 'LEFT' ? s.slice(0, k) : (k === 0 ? '' : s.slice(-k)));
      }
      case 'REPLACE': {
        nArgs(n, 3);
        const [x, a, b] = todos();
        if (x === null || a === null || b === null) return null;
        const alvo = paraTexto(a);
        const s = alvo === '' ? paraTexto(x) : paraTexto(x).replace(new RegExp(reEsc(alvo), 'gi'), () => paraTexto(b));
        return V(tVar(Math.max(1, s.length)), s);
      }
      case 'REPLICATE': { nArgs(n, 2); const x = A(0), k = A(1); if (x === null || k === null) return null; const q = conv(k, T_INT).v; return q < 0 ? null : tStr(paraTexto(x).repeat(Math.min(q, 8000))); }
      case 'REVERSE': { nArgs(n, 1); const x = A(0); return x === null ? null : tStr(paraTexto(x).split('').reverse().join('')); }
      case 'SPACE': { nArgs(n, 1); const k = A(0); return k === null ? null : tStr(' '.repeat(Math.max(0, conv(k, T_INT).v))); }
      case 'CHARINDEX': {
        nArgs(n, 2, 3);
        const a = A(0), x = A(1);
        if (a === null || x === null) return null;
        const ini = n.args[2] ? Math.max(1, conv(A(2), T_INT).v) : 1;
        return V(T_INT, paraTexto(x).toUpperCase().indexOf(paraTexto(a).toUpperCase(), ini - 1) + 1);
      }
      case 'PATINDEX': { nArgs(n, 2); const p = A(0), x = A(1); if (p === null || x === null) return null; const re = likeRe(paraTexto(p).replace(/^%/, '').replace(/%$/, ''), null); const s = paraTexto(x); const src = re.source.slice(1, -1); const m = new RegExp(src, 'i').exec(s); return V(T_INT, m ? m.index + 1 : 0); }
      case 'STUFF': {
        nArgs(n, 4);
        const [x, i0, l0, ins] = todos();
        if (x === null || i0 === null || l0 === null) return null;
        const s = paraTexto(x), i = conv(i0, T_INT).v, l = conv(l0, T_INT).v;
        if (i < 1 || i > s.length || l < 0) return null;
        return tStr(s.slice(0, i - 1) + (ins === null ? '' : paraTexto(ins)) + s.slice(i - 1 + l));
      }
      case 'CONCAT': { if (n.args.length < 2) nArgs(n, 2, 254); return tStr(todos().map(x => (x === null ? '' : paraTexto(x))).join('')); }
      case 'CONCAT_WS': { if (n.args.length < 3) nArgs(n, 3, 254); const [sep, ...r] = todos(); return tStr(r.filter(x => x !== null).map(x => paraTexto(x)).join(sep === null ? '' : paraTexto(sep))); }
      case 'STR': {
        nArgs(n, 1, 3);
        const x = A(0); if (x === null) return null;
        const len = n.args[1] ? conv(A(1), T_INT).v : 10, dec = n.args[2] ? Math.min(16, conv(A(2), T_INT).v) : 0;
        const s = arred(conv(x, T_FLOAT).v, dec).toFixed(dec);
        return tStr(s.length > len ? '*'.repeat(len) : s.padStart(len, ' '));
      }
      case 'ASCII': case 'UNICODE': { nArgs(n, 1); const x = A(0); if (x === null) return null; const s = paraTexto(x); return s ? V(T_INT, s.codePointAt(0)) : null; }
      case 'CHAR': case 'NCHAR': { nArgs(n, 1); const x = A(0); return x === null ? null : tStr(String.fromCharCode(conv(x, T_INT).v)); }
      case 'QUOTENAME': { nArgs(n, 1, 2); const x = A(0); return x === null ? null : tStr('[' + paraTexto(x).replace(/]/g, ']]') + ']'); }
      // ----- matemáticas
      case 'ABS': {
        nArgs(n, 1);
        let x = A(0); if (x === null) return null;
        if (ehStr(x.t)) x = conv(x, T_FLOAT);
        if (!ehNum(x.t)) throw erro(8116, 'O tipo de dados de argumento ' + x.t.b + ' é inválido para o argumento 1 da função abs.', 'lote');
        return V(x.t, Math.abs(x.v));
      }
      case 'ROUND': {
        nArgs(n, 2, 3);
        let x = A(0); const k0 = A(1);
        if (x === null || k0 === null) return null;
        if (ehStr(x.t)) x = conv(x, T_FLOAT);
        if (!ehNum(x.t)) throw erro(8116, 'O tipo de dados de argumento ' + x.t.b + ' é inválido para o argumento 1 da função round.', 'lote');
        const k = conv(k0, T_INT).v;
        const truncar = n.args[2] && conv(A(2), T_INT).v !== 0;
        const r = k >= 0 ? (truncar ? trunca(x.v, k) : arred(x.v, k)) : (truncar ? Math.trunc(x.v / Math.pow(10, -k)) * Math.pow(10, -k) : arred(x.v / Math.pow(10, -k), 0) * Math.pow(10, -k));
        if (x.t.b === 'decimal') {
          let t = x.t;
          if (Math.abs(r) >= Math.pow(10, t.p - t.s)) t = tDec(Math.min(38, t.p + 1), t.s);
          return V(t, arred(r, t.s));
        }
        return V(x.t, r);
      }
      case 'CEILING': case 'FLOOR': {
        nArgs(n, 1);
        let x = A(0); if (x === null) return null;
        if (ehStr(x.t)) x = conv(x, T_FLOAT);
        const r = N === 'CEILING' ? Math.ceil(x.v) : Math.floor(x.v);
        return V(x.t.b === 'decimal' ? tDec(Math.min(38, x.t.p - x.t.s + 1), 0) : x.t, r || 0);
      }
      case 'POWER': {
        nArgs(n, 2);
        const x = A(0), y = A(1);
        if (x === null || y === null) return null;
        const r = Math.pow(conv(x, T_FLOAT).v, conv(y, T_FLOAT).v);
        if (ehInt(x.t)) return V(x.t.b === 'bigint' ? T_BIG : T_INT, Math.trunc(r));
        if (x.t.b === 'decimal') return V(tDec(38, x.t.s), arred(r, x.t.s));
        return V(T_FLOAT, r);
      }
      case 'SQRT': case 'SQUARE': case 'EXP': case 'LOG10': case 'SIN': case 'COS': case 'TAN': {
        nArgs(n, 1); const x = A(0); if (x === null) return null;
        const v = conv(x, T_FLOAT).v;
        if (N === 'SQRT' && v < 0) throw erro(3623, 'Ocorreu uma operação de ponto flutuante inválida.', 'stmt');
        return V(T_FLOAT, N === 'SQRT' ? Math.sqrt(v) : N === 'SQUARE' ? v * v : N === 'EXP' ? Math.exp(v) : N === 'LOG10' ? Math.log10(v) : Math[N.toLowerCase()](v));
      }
      case 'LOG': { nArgs(n, 1, 2); const x = A(0); if (x === null) return null; const v = conv(x, T_FLOAT).v; return V(T_FLOAT, n.args[1] ? Math.log(v) / Math.log(conv(A(1), T_FLOAT).v) : Math.log(v)); }
      case 'SIGN': { nArgs(n, 1); const x = A(0); if (x === null) return null; return V(x.t, Math.sign(conv(x, T_FLOAT).v)); }
      case 'PI': nArgs(n, 0); return V(T_FLOAT, Math.PI);
      case 'RAND': nArgs(n, 0, 1); return V(T_FLOAT, Math.random());
      // ----- nulos e condicionais
      case 'ISNULL': {
        nArgs(n, 2);
        const a = A(0);
        if (a !== null) return a;
        const b = A(1);
        if (b === null) return null;
        const ta = tipoEstatico(n.args[0], sc, ctx);
        return ta ? conv(b, ta) : b;
      }
      case 'COALESCE': {
        if (n.args.length < 2) throw erro(174, 'A função coalesce requer pelo menos 2 argumentos.', 'lote');
        for (let i = 0; i < n.args.length; i++) { const v = A(i); if (v !== null) return unificar(v, n.args, sc, ctx); }
        return null;
      }
      case 'NULLIF': { nArgs(n, 2); const a = A(0), b = A(1); return cmp(a, b) === 0 ? null : a; }
      case 'CHOOSE': { if (n.args.length < 2) nArgs(n, 2, 254); const i = A(0); if (i === null) return null; const k = conv(i, T_INT).v; return k >= 1 && k < n.args.length ? A(k) : null; }
      case 'ISNUMERIC': { nArgs(n, 1); const x = A(0); if (x === null) return V(T_INT, 0); if (ehNum(x.t)) return V(T_INT, 1); return V(T_INT, ehStr(x.t) && /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/.test(x.v) ? 1 : 0); }
      // ----- sistema
      case 'SCOPE_IDENTITY': nArgs(n, 0); return ctx.identEscopo === null || ctx.identEscopo === undefined ? null : V(tDec(38, 0), ctx.identEscopo);
      case 'IDENT_CURRENT': { nArgs(n, 1); const t = ctx.db.tabelas.get(String(textoDe(A(0))).toLowerCase()); return t && t.identAtual !== null && t.identAtual !== undefined ? V(tDec(38, 0), t.identAtual) : null; }
      case 'OBJECT_ID': {
        nArgs(n, 1, 2);
        const x = A(0); if (x === null) return null;
        let nome = paraTexto(x).replace(/\[|\]/g, '');
        nome = nome.split('.').filter(Boolean).pop() || '';
        const tipo = n.args[1] ? String(textoDe(A(1))).trim().toUpperCase() : null;
        const o = ctx.db.objeto(nome);
        if (!o || (tipo && o.tipo !== tipo && !(tipo === 'FN' && o.tipo === 'IF'))) return null;
        return V(T_INT, o.obj.id);
      }
      case 'DB_NAME': return tStr(ctx.db.nome);
      case 'USER_NAME': case 'SUSER_NAME': case 'SUSER_SNAME': return tStr('aluno');
      case 'HOST_NAME': return tStr('NAVEGADOR');
      case 'APP_NAME': return tStr('Simulador T-SQL da prova');
      case 'NEWID': nArgs(n, 0); return tStr('xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16).toUpperCase(); }));
      case 'ERROR_MESSAGE': case 'ERROR_NUMBER': case 'ERROR_SEVERITY': case 'ERROR_STATE': case 'ERROR_LINE': case 'ERROR_PROCEDURE': {
        const e = ctx.erroCatch;
        if (!e) return null;
        if (N === 'ERROR_MESSAGE') return V(tNVar(4000), e.message);
        if (N === 'ERROR_PROCEDURE') return e.proc ? tStr(e.proc) : null;
        return V(T_INT, N === 'ERROR_NUMBER' ? e.num : N === 'ERROR_SEVERITY' ? e.nivel : N === 'ERROR_STATE' ? e.estado : (e.linha || 0));
      }
      case 'UPDATE': throw erro(0, 'UPDATE(coluna) só pode ser usada como condição dentro de um trigger (ex.: IF UPDATE(coluna)).', 'lote');
      case 'COLUMNS_UPDATED': throw naoSuportado('COLUMNS_UPDATED()', n.linha);
      case 'ROW_NUMBER': case 'RANK': case 'DENSE_RANK': case 'NTILE': case 'LAG': case 'LEAD': throw naoSuportado('funções de janela (' + N + ')', n.linha);
      case 'PARSE': case 'TRY_PARSE': throw naoSuportado(N + ' (use CONVERT com estilo)', n.linha);
      default: {
        const e = erro(195, "'" + n.nomeOrig + "' não é um nome de função interna reconhecido.", 'lote');
        if (ctx.db.funcoes.has(n.nomeOrig.toLowerCase())) e.dica = 'Funções criadas com CREATE FUNCTION devem ser chamadas com o esquema: dbo.' + n.nomeOrig + '(...).';
        throw e;
      }
    }
  }

  function varGlobal(n, ctx) {
    switch (n.nome) {
      case '@@ROWCOUNT': return V(T_INT, ctx.run.rowcount);
      case '@@IDENTITY': return ctx.run.identidade === null ? null : V(tDec(38, 0), ctx.run.identidade);
      case '@@TRANCOUNT': return V(T_INT, ctx.db.trancount);
      case '@@ERROR': return V(T_INT, ctx.run.erro);
      case '@@FETCH_STATUS': return V(T_INT, ctx.run.fetchStatus);
      case '@@NESTLEVEL': return V(T_INT, ctx.nivel);
      case '@@VERSION': return tStr('Simulador T-SQL da prova (subconjunto do Microsoft SQL Server, executado no navegador)');
      case '@@SERVERNAME': return tStr('SIMULADOR');
      case '@@SPID': return V(T_INT, 55);
      case '@@DATEFIRST': return V(T_INT, 7);
      case '@@LANGUAGE': return tStr('Português (Brasil)');
      case '@@PROCID': return V(T_INT, 0);
      default: throw erro(137, 'É necessário declarar a variável escalar "' + n.nome + '".', 'lote');
    }
  }

  // =====================================================================
  //  BANCO
  // =====================================================================
  const PADRAO = { padrao: true };
  const IDENT_PEND = { identPend: true };

  class Banco {
    constructor(nome) {
      this.nome = nome || 'PROVA';
      this.tabelas = new Map(); this.procs = new Map(); this.gatilhos = new Map(); this.views = new Map(); this.funcoes = new Map();
      this.log = []; this.trancount = 0; this.txMarca = 0; this.epoca = 0; this.dmlProf = 0; this.proxId = 245575913;
    }
    clonar() {
      const b = new Banco(this.nome);
      for (const [k, t] of this.tabelas) b.tabelas.set(k, Object.assign({}, t, { linhas: t.linhas.slice() }));
      b.procs = new Map(this.procs); b.gatilhos = new Map(this.gatilhos); b.views = new Map(this.views); b.funcoes = new Map(this.funcoes);
      b.proxId = this.proxId;
      return b;
    }
    desfazer(marca) { while (this.log.length > marca) this.log.pop()(); }
    novoId() { this.proxId += 16000057; return this.proxId % 2147483647; }
    objeto(nome) {
      const k = String(nome).toLowerCase();
      if (this.tabelas.has(k)) return { tipo: 'U', obj: this.tabelas.get(k) };
      if (this.procs.has(k)) return { tipo: 'P', obj: this.procs.get(k) };
      if (this.gatilhos.has(k)) return { tipo: 'TR', obj: this.gatilhos.get(k) };
      if (this.views.has(k)) return { tipo: 'V', obj: this.views.get(k) };
      if (this.funcoes.has(k)) { const f = this.funcoes.get(k); return { tipo: f.tabela ? 'IF' : 'FN', obj: f }; }
      for (const t of this.tabelas.values()) for (const r of [t.pk].concat(t.unicas, t.fks, t.checks)) if (r && r.nome && r.nome.toLowerCase() === k) return { tipo: 'C', obj: r };
      return null;
    }

    /**
     * Executa scripts. fontes: [{ texto, origem }]. Cada fonte é dividida em lotes por GO.
     * Retorna { saidas, tabelas, objetos, ms }.
     */
    executar(fontes, opcoes) {
      opcoes = opcoes || {};
      const run = {
        saidas: [], passos: 0, limite: opcoes.limitePassos || 400000, inicio: Date.now(), tempoMax: opcoes.tempoMax || 4000,
        agora: opcoes.agora || agoraLocal, rowcount: 0, erro: 0, identidade: null, nocount: false, cursores: new Map(), pilhaGat: [],
        identityInsert: null, fetchStatus: -1, varsAnteriores: new Set(), avisoNulo: false, xactAbort: false, parar: false, maxLinhasGrade: opcoes.maxLinhasGrade || 200
      };
      for (const f of fontes) {
        if (!f || !f.texto || !f.texto.trim()) continue;
        for (const lote of dividirLotes(f.texto)) { executarLote(this, run, lote, f.origem || 'script'); if (run.parar) break; }
        if (run.parar) break;
      }
      if (this.trancount > 0) saida(run, { tipo: 'dica', texto: 'A execução terminou com uma transação aberta (@@TRANCOUNT = ' + this.trancount + '). Faltou COMMIT ou ROLLBACK?' });
      if (!run.saidas.some(x => x.tipo !== 'dica')) saida(run, { tipo: 'msg', texto: 'Comandos concluídos com êxito.' });
      return { saidas: run.saidas, ms: Date.now() - run.inicio, passos: run.passos, tabelas: this.resumoTabelas(opcoes.maxLinhasTabela || 100), objetos: this.resumoObjetos() };
    }
    resumoTabelas(max) {
      return [...this.tabelas.values()].map(t => ({
        nome: t.nome, colunas: t.cols.map(c => ({ nome: c.nome, tipo: textoTipo(c.t) })),
        linhas: t.linhas.slice(0, max).map(r => r.map(paraGrade)), total: t.linhas.length
      }));
    }
    resumoObjetos() {
      return {
        procedures: [...this.procs.values()].map(p => p.nome),
        triggers: [...this.gatilhos.values()].map(g => ({ nome: g.nome, tabela: g.tabelaNome, momento: g.momento === 'INSTEAD' ? 'INSTEAD OF' : 'AFTER', eventos: g.eventos })),
        views: [...this.views.values()].map(v => v.nome),
        funcoes: [...this.funcoes.values()].map(f => f.nome)
      };
    }
  }
  function agoraLocal() { const d = new Date(); return dtMs(d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds()); }

  // ---------- saída ----------
  function saida(run, o) {
    if (run.saidas.length >= 500) {
      if (!run.cortado) { run.cortado = true; run.saidas.push({ tipo: 'dica', texto: 'Saída muito longa: as mensagens seguintes foram omitidas.' }); }
      return;
    }
    run.saidas.push(o);
  }
  const msg = (ctx, texto) => saida(ctx.run, { tipo: 'msg', texto });
  const dica = (ctx, texto) => saida(ctx.run, { tipo: 'dica', texto });
  function afetadas(ctx, n) { if (!ctx.run.nocount) msg(ctx, '(' + n + (n === 1 ? ' linha afetada)' : ' linhas afetadas)')); }
  function avisoNulos(ctx) { if (ctx.run.avisoNulo) { ctx.run.avisoNulo = false; msg(ctx, 'Aviso: o valor nulo é eliminado por uma agregação ou outra operação SET.'); } }
  function grade(ctx, res, st) {
    if (ctx.run.capturar) { ctx.run.capturar.push(res); return; }
    const max = ctx.run.maxLinhasGrade;
    saida(ctx.run, { tipo: 'grade', colunas: res.cols.map(c => c.nome), tipos: res.cols.map(c => textoTipo(c.t)), linhas: res.linhas.slice(0, max).map(l => l.map(paraGrade)), total: res.linhas.length, linha: st && st.linha, origem: st && st.origem, proc: ctx.proc });
  }
  function emitirErro(run, e) {
    saida(run, { tipo: 'erro', num: e.num, nivel: e.nivel, estado: e.estado, proc: e.proc || null, linha: e.linha || null, origem: e.origem || null, texto: e.message, dica: e.dica || null });
  }

  function novoCtx(db, run, pai, extra) {
    return Object.assign({ db, run, vars: new Map(), nivel: pai ? pai.nivel : 0, proc: null, gat: null, tryProf: pai ? pai.tryProf : 0, erroCatch: pai ? pai.erroCatch : null, fezRollback: false, identEscopo: null }, extra || {});
  }

  function executarLote(db, run, lote, origem) {
    let stmts;
    try {
      const toks = lexar(lote.texto, origem, lote.linha);
      stmts = new Parser(toks, lote.texto).lote();
      checarVariaveis(stmts, new Set(), run);
    } catch (e) {
      if (!(e instanceof ErroSQL)) throw e;
      if (!e.origem) e.origem = origem;
      emitirErro(run, e);
      return;
    }
    const ctx = novoCtx(db, run, null);
    try { execLista(stmts, ctx); }
    catch (e) {
      if (!(e instanceof ErroSQL)) {
        emitirErro(run, erro(0, 'Erro interno do simulador: ' + (e && e.message) + '. Avise o professor; o seu código pode estar correto.', 'lote'));
        run.parar = true;
        if (typeof console !== 'undefined') console.error(e);
        return;
      }
      if (!e.origem) e.origem = origem;
      emitirErro(run, e);
      if (e.fatal) run.parar = true;
    } finally {
      for (const k of ctx.vars.keys()) run.varsAnteriores.add(k);
    }
  }

  /** Erro 137 em tempo de compilação: variável usada sem DECLARE (no lote ou no corpo do objeto). */
  function checarVariaveis(stmts, declaradas, run) {
    const decl = new Set(declaradas);
    const usos = [];
    let linha = null, origem = null;
    const usa = (nome, l) => { if (nome && nome[0] === '@' && nome[1] !== '@') usos.push({ nome, linha: l || linha, origem }); };
    (function walk(n) {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) { n.forEach(walk); return; }
      if (n.linha) linha = n.linha;
      if (n.origem) origem = n.origem;
      switch (n.k) {
        case 'cproc': case 'cgat': case 'cfunc': return;
        case 'declare': n.vars.forEach(v => decl.add(v.nome.toLowerCase())); break;
        case 'var': usa(n.nome, n.linha); break;
        case 'setvar': usa(n.v); break;
        case 'exec': if (n.ret) usa(n.ret); break;
        case 'fetch': n.vars.forEach(v => usa(v)); break;
        case 'insert': usa(n.tabela); break;
        case 'update': usa(n.alvo); (n.sets || []).forEach(s => s.v && usa(s.v)); break;
        case 'delete': usa(n.alvo); break;
        case 'tab': usa(n.nome); break;
      }
      if (n.atrib) usa(n.atrib);
      for (const key in n) { if (key === 'val' || key === 't' || key === 'tipo') continue; const v = n[key]; if (v && typeof v === 'object') walk(v); }
    })(stmts);
    for (const u of usos) {
      if (!decl.has(u.nome.toLowerCase())) {
        const e = erro(137, 'É necessário declarar a variável escalar "' + u.nome + '".', 'lote', { linha: u.linha, origem: u.origem });
        if (run && run.varsAnteriores.has(u.nome.toLowerCase())) e.dica = 'A variável foi declarada em um lote anterior: variáveis deixam de existir depois do GO.';
        throw e;
      }
    }
  }

  // =====================================================================
  //  INSTRUÇÕES
  // =====================================================================
  function execLista(lista, ctx) {
    for (const st of lista) {
      passo(ctx);
      let r;
      try { r = execStmt(st, ctx); ctx.run.erro = 0; }
      catch (e) {
        if (!(e instanceof ErroSQL) || e.fatal) throw e;
        if (!e.linha) e.linha = st.linha;
        if (!e.origem) e.origem = st.origem;
        if (!e.proc && ctx.proc) e.proc = ctx.proc;
        ctx.run.erro = e.num;
        if (ctx.run.xactAbort && ctx.db.trancount > 0) { ctx.db.desfazer(ctx.db.txMarca); ctx.db.trancount = 0; ctx.db.epoca++; e.escopo = 'lote'; }
        if (e.escopo === 'stmt' && !ctx.tryProf) { emitirErro(ctx.run, e); continue; }
        throw e;
      }
      if (r) return r;
    }
    return null;
  }

  function comTransacao(ctx, fn) {
    const db = ctx.db;
    const implicita = db.trancount === 0;
    if (implicita) { db.trancount = 1; db.txMarca = db.log.length; }
    const marca = db.log.length, epoca = db.epoca;
    db.dmlProf++;
    try { return fn(); }
    catch (e) { if (db.epoca === epoca) db.desfazer(marca); throw e; }
    finally {
      db.dmlProf--;
      if (implicita && db.epoca === epoca) db.trancount = 0;
      if (db.trancount === 0 && db.dmlProf === 0) db.log.length = 0;
    }
  }
  function setObj(ctx, mapa, k, v) {
    const ant = mapa.get(k);
    if (v === undefined) mapa.delete(k); else mapa.set(k, v);
    ctx.db.log.push(() => { if (ant === undefined) mapa.delete(k); else mapa.set(k, ant); });
  }

  function atribuirVar(ctx, nome, op, val) {
    const v = ctx.vars.get(nome.toLowerCase());
    if (!v) throw erroVar(nome, ctx);
    if (v.tabela) throw erro(137, 'É necessário declarar a variável escalar "' + nome + '".', 'lote');
    if (op && op !== '=') val = aritm(op[0], v.val, val);
    v.val = conv(val, v.t);
  }

  function execStmt(st, ctx) {
    const db = ctx.db, run = ctx.run;
    switch (st.k) {
      case 'nada': return null;
      case 'select': return execSelect(st, ctx);
      case 'insert': comTransacao(ctx, () => execInsert(st, ctx)); return null;
      case 'update': comTransacao(ctx, () => execUpdate(st, ctx)); return null;
      case 'delete': comTransacao(ctx, () => execDelete(st, ctx)); return null;
      case 'truncate': comTransacao(ctx, () => execTruncate(st, ctx)); return null;
      case 'declare':
        for (const d of st.vars) {
          const k = d.nome.toLowerCase();
          const ex = ctx.vars.get(k);
          if (ex && ex.decl !== d) throw erro(134, "O nome da variável '" + d.nome + "' já foi declarado. Os nomes das variáveis devem ser exclusivos em um lote ou procedimento armazenado.", 'lote');
          if (d.tabela) { if (!ex) ctx.vars.set(k, { decl: d, tabela: criarTabelaObj(ctx, d.nome, d.tabela, true) }); continue; }
          const val = d.ini ? conv(evalE(d.ini, null, ctx), d.tipo) : (ex ? ex.val : null);
          ctx.vars.set(k, { decl: d, t: d.tipo, val });
        }
        return null;
      case 'setvar': {
        const val = evalE(st.e, null, ctx);
        atribuirVar(ctx, st.v, st.op, val);
        run.rowcount = 1;
        return null;
      }
      case 'setopt': {
        if (st.opc === 'NOCOUNT') run.nocount = st.on;
        else if (st.opc === 'XACT_ABORT') run.xactAbort = st.on;
        else if (st.opc === 'IDENTITY_INSERT') {
          const t = obterTabela(st.tab, ctx, false);
          if (!t.cols.some(c => c.ident)) throw erro(8106, "A tabela '" + t.nome + "' não tem a propriedade de identidade. Não é possível realizar a operação SET.", 'stmt');
          run.identityInsert = st.on ? t.nome.toLowerCase() : null;
        } else if (st.opc === 'LANGUAGE' || st.opc === 'DATEFORMAT' || st.opc === 'DATEFIRST') dica(ctx, 'O simulador usa sempre idioma português (datas dd/mm/aaaa ou aaaa-mm-dd, domingo = dia 1); SET ' + st.opc + ' foi ignorado.');
        return null;
      }
      case 'if': {
        const c = evalBool(st.c, null, ctx);
        run.rowcount = 0;
        if (c === true) return execStmt(st.entao, ctx);
        if (st.senao) return execStmt(st.senao, ctx);
        return null;
      }
      case 'while': {
        for (;;) {
          passo(ctx);
          if (evalBool(st.c, null, ctx) !== true) break;
          const r = execStmt(st.corpo, ctx);
          if (r) { if (r.sinal === 'break') break; if (r.sinal === 'continue') continue; return r; }
        }
        return null;
      }
      case 'bloco': return execLista(st.corpo, ctx);
      case 'print': {
        let v;
        try { v = evalE(st.e, null, ctx); }
        catch (e) { if (e instanceof ErroSQL && e.num === 245 && !e.dica) e.dica = 'Para juntar texto e número, converta o número: \'Total: \' + CAST(@x AS VARCHAR(10)).'; throw e; }
        msg(ctx, v === null ? '' : paraTexto(v).slice(0, 8000));
        run.rowcount = 0;
        return null;
      }
      case 'return': return { sinal: 'return', valor: st.e ? evalE(st.e, null, ctx) : null };
      case 'break': return { sinal: 'break' };
      case 'continue': return { sinal: 'continue' };
      case 'begintran':
        if (db.trancount === 0) db.txMarca = db.log.length;
        db.trancount++; run.rowcount = 0;
        return null;
      case 'commit':
        if (db.trancount === 0) throw erro(3902, 'A solicitação COMMIT TRANSACTION não tem BEGIN TRANSACTION correspondente.', 'stmt');
        db.trancount--;
        if (db.trancount === 0 && db.dmlProf === 0) db.log.length = 0;
        run.rowcount = 0;
        return null;
      case 'rollback':
        if (db.trancount === 0) {
          const e = erro(3903, 'A solicitação ROLLBACK TRANSACTION não tem BEGIN TRANSACTION correspondente.', 'stmt');
          if (!ctx.gat) e.dica = 'Fora de um trigger, só existe transação para desfazer depois de um BEGIN TRANSACTION.';
          throw e;
        }
        db.desfazer(db.txMarca); db.trancount = 0; db.epoca++;
        if (ctx.gat) { ctx.fezRollback = true; ctx.linhaRollback = st.linha; }
        run.rowcount = 0;
        return null;
      case 'raiserror': return execRaiserror(st, ctx);
      case 'throw': {
        if (!st.args) {
          if (!ctx.erroCatch) throw erro(10704, 'Para relançar uma exceção, THROW deve estar dentro de um bloco CATCH.', 'lote');
          const o = ctx.erroCatch;
          throw erro(o.num, o.message, 'lote', { nivel: o.nivel, estado: o.estado, proc: o.proc, linha: o.linha, origem: o.origem });
        }
        const [a, b, c] = st.args.map(x => evalE(x, null, ctx));
        const num = conv(a, T_INT).v;
        if (num < 50000) throw erro(35100, 'O número de erro ' + num + ' em THROW está fora do intervalo válido. Especifique um número de erro no intervalo válido de 50000 a 2147483647.', 'lote');
        throw erro(num, b === null ? '' : paraTexto(b), 'lote', { nivel: 16, estado: conv(c, T_INT).v });
      }
      case 'try': {
        ctx.tryProf++;
        try { const r = execLista(st.corpo, ctx); ctx.tryProf--; return r; }
        catch (e) {
          ctx.tryProf--;
          if (!(e instanceof ErroSQL) || e.fatal) throw e;
          if (!e.linha) e.linha = st.linha;
          const ant = ctx.erroCatch;
          ctx.erroCatch = e;
          try { return execLista(st.captura, ctx); } finally { ctx.erroCatch = ant; }
        }
      }
      case 'exec': return execExec(st, ctx);
      case 'execdin': {
        const v = evalE(st.e, null, ctx);
        if (v === null) return null;
        if (ctx.nivel + 1 > 32) throw erro(217, 'Nível máximo de aninhamento excedido (limite 32).', 'lote');
        const toks = lexar(paraTexto(v), 'SQL dinâmico', 1);
        const stmts = new Parser(toks, paraTexto(v)).lote();
        checarVariaveis(stmts, new Set());
        execLista(stmts, novoCtx(db, run, ctx, { nivel: ctx.nivel + 1 }));
        return null;
      }
      case 'cursor': {
        const k = st.nome.toLowerCase();
        if (run.cursores.has(k)) throw erro(16915, "Já existe um cursor com o nome '" + st.nome + "'.", 'stmt');
        run.cursores.set(k, { nome: st.nome, q: st.q, aberto: false, linhas: [], pos: -1 });
        return null;
      }
      case 'open': case 'close': case 'deallocate': case 'fetch': return execCursor(st, ctx);
      case 'use':
        if (st.nome.toLowerCase() !== db.nome.toLowerCase() && st.nome.toLowerCase() !== 'master') throw erro(911, "O banco de dados '" + st.nome + "' não existe. Neste simulador há apenas o banco " + db.nome + '.', 'lote');
        return null;
      case 'ctable': comTransacao(ctx, () => { const k = st.nome.toLowerCase(); if (db.objeto(st.nome)) throw erroExiste(st.nome); setObj(ctx, db.tabelas, k, criarTabelaObj(ctx, st.nome, st.def, false)); }); return null;
      case 'altertable': comTransacao(ctx, () => execAlterTable(st, ctx)); return null;
      case 'cproc': case 'cgat': case 'cview': case 'cfunc': comTransacao(ctx, () => criarModulo(st, ctx)); return null;
      case 'drop': comTransacao(ctx, () => execDrop(st, ctx)); return null;
      default: throw naoSuportado('instrução ' + st.k, st.linha);
    }
  }
  const erroExiste = nome => { const e = erro(2714, "Já existe um objeto com nome '" + nome + "' no banco de dados.", 'lote'); e.dica = 'Para recriar, use CREATE OR ALTER (ou DROP antes do CREATE).'; return e; };

  function execSelect(st, ctx) {
    const q = st.q, c = q.corpo;
    const atrib = c.itens.filter(i => i.atrib);
    if (atrib.length && atrib.length !== c.itens.length) throw erro(141, 'Uma instrução SELECT que atribui um valor a uma variável não deve ser combinada com operações de recuperação de dados.', 'lote');
    if (atrib.length) {
      if (c.into) throw erro(102, "Sintaxe incorreta próxima a 'INTO'.", 'lote');
      const res = consulta(q, ctx, null);
      for (const row of res.linhas) res.itens.forEach((it, i) => atribuirVar(ctx, it.atrib, it.op, row[i]));
      ctx.run.rowcount = res.linhas.length;
      avisoNulos(ctx);
      return null;
    }
    if (c.into) {
      comTransacao(ctx, () => {
        const res = consulta(q, ctx, null);
        if (ctx.db.objeto(c.into)) throw erroExiste(c.into);
        res.cols.forEach((col, i) => { if (!col.nome) throw erro(1038, 'Um objeto ou nome de coluna está ausente ou vazio. Na coluna ' + (i + 1) + ' do SELECT INTO, use um apelido (AS nome).', 'lote'); });
        const cols = res.cols.map(col => ({ nome: col.nome, t: ehStr(col.t) && !col.t.n ? Object.assign({}, col.t, { n: 8000 }) : col.t, nulo: true, ident: null, padrao: null }));
        const tab = { id: ctx.db.novoId(), nome: c.into, cols, linhas: [], pk: null, unicas: [], fks: [], checks: [], identAtual: null };
        setObj(ctx, ctx.db.tabelas, c.into.toLowerCase(), tab);
        res.linhas.forEach(l => inserirLinha(ctx, tab, l.slice()));
        ctx.run.rowcount = res.linhas.length;
        afetadas(ctx, res.linhas.length);
      });
      avisoNulos(ctx);
      return null;
    }
    const res = consulta(q, ctx, null);
    grade(ctx, res, st);
    ctx.run.rowcount = res.linhas.length;
    afetadas(ctx, res.linhas.length);
    avisoNulos(ctx);
    return null;
  }

  function execRaiserror(st, ctx) {
    const vals = st.args.map(a => evalE(a, null, ctx));
    const [m, sev, est, ...params] = vals;
    if (sev === undefined || est === undefined) throw erro(102, "Sintaxe incorreta próxima a ')'. RAISERROR precisa de mensagem, gravidade e estado: RAISERROR('msg', 16, 1).", 'lote');
    let texto = m === null ? '' : ehNum(m.t) ? 'Mensagem de erro ' + m.v + ' (mensagens cadastradas não existem no simulador).' : paraTexto(m);
    let i = 0;
    texto = texto.replace(/%%|%[-+ 0#]*\d*(?:\.\d+)?(?:l|h|I64)?([dius xXo])/g, (s, tp) => {
      if (s === '%%') return '%';
      const p = params[i++];
      if (p === undefined) return '(null)';
      if (p === null) return '(null)';
      return tp === 's' ? paraTexto(p) : String(conv(p, T_BIG).v);
    });
    const nivel = sev === null ? 16 : conv(sev, T_INT).v;
    if (nivel > 18) throw erro(2754, 'Níveis de gravidade de erros maiores que 18 só podem ser especificados por membros da função sysadmin, usando a opção WITH LOG.', 'stmt');
    if (nivel <= 10) { msg(ctx, texto); return null; }
    throw erro(50000, texto, 'stmt', { nivel, estado: est === null ? 1 : conv(est, T_INT).v });
  }

  function execCursor(st, ctx) {
    const c = ctx.run.cursores.get(st.cursor.toLowerCase());
    if (!c) throw erro(16916, "Um cursor com o nome '" + st.cursor + "' não existe.", 'stmt');
    if (st.k === 'open') {
      if (c.aberto) throw erro(16905, 'O cursor já está aberto.', 'stmt');
      c.linhas = consulta(c.q, ctx, null).linhas; c.pos = -1; c.aberto = true;
      ctx.run.rowcount = c.linhas.length;
      return null;
    }
    if (st.k === 'close') { if (!c.aberto) throw erro(16917, 'O cursor não está aberto.', 'stmt'); c.aberto = false; return null; }
    if (st.k === 'deallocate') { ctx.run.cursores.delete(st.cursor.toLowerCase()); return null; }
    if (!c.aberto) throw erro(16917, 'O cursor não está aberto.', 'stmt');
    if (st.dir === 'NEXT') c.pos++; else if (st.dir === 'PRIOR') c.pos--; else if (st.dir === 'FIRST') c.pos = 0; else c.pos = c.linhas.length - 1;
    if (c.pos < 0 || c.pos >= c.linhas.length) { c.pos = Math.max(-1, Math.min(c.pos, c.linhas.length)); ctx.run.fetchStatus = -1; ctx.run.rowcount = 0; return null; }
    const row = c.linhas[c.pos];
    if (st.vars.length) {
      if (st.vars.length !== row.length) throw erro(16924, 'Instrução FETCH do cursor: o número de variáveis declaradas na lista INTO deve corresponder ao número de colunas selecionadas.', 'stmt');
      st.vars.forEach((v, i) => atribuirVar(ctx, v, '=', row[i]));
    }
    ctx.run.fetchStatus = 0; ctx.run.rowcount = 1;
    return null;
  }

  // =====================================================================
  //  TABELAS E RESTRIÇÕES
  // =====================================================================
  function obterTabela(nome, ctx, escrita) {
    const k = nome.toLowerCase();
    if (k[0] === '@') {
      const v = ctx.vars.get(k);
      if (!v) throw erro(1087, 'É necessário declarar a variável de tabela "' + nome + '".', 'lote');
      if (!v.tabela) throw erro(1087, 'A variável "' + nome + '" não é uma variável de tabela.', 'lote');
      return v.tabela;
    }
    if ((k === 'inserted' || k === 'deleted')) {
      if (ctx.gat) {
        if (escrita) throw erro(286, 'As tabelas lógicas INSERTED e DELETED não podem ser atualizadas.', 'lote');
        return k === 'inserted' ? ctx.gat.ins : ctx.gat.del;
      }
      const e = erro(208, "Nome de objeto '" + nome + "' inválido.", 'lote');
      e.dica = 'INSERTED e DELETED só existem dentro de um trigger.';
      throw e;
    }
    const t = ctx.db.tabelas.get(k);
    if (t) return t;
    if (ctx.db.views.has(k) && escrita) throw naoSuportado('INSERT/UPDATE/DELETE em uma VIEW');
    const e = erro(208, "Nome de objeto '" + nome + "' inválido.", 'lote');
    const outro = ctx.db.objeto(nome);
    if (outro) e.dica = nome + ' não é uma tabela (é ' + ({ P: 'uma procedure', TR: 'um trigger', FN: 'uma função', IF: 'uma função', V: 'uma view' }[outro.tipo] || 'outro objeto') + ').';
    throw e;
  }
  const idxCol = (tab, nome) => { const i = idxDe(tab.cols)[nome.toLowerCase()]; return i === undefined ? -1 : i; };
  const chaveLinha = (r, cols) => cols.map(ci => chave(r[ci])).join('\u0001');

  function criarTabelaObj(ctx, nome, def, ehVar) {
    const cols = def.cols.map(c => ({ nome: c.nome, t: c.tipo, nulo: c.nulo, ident: c.ident, padrao: c.padrao }));
    const nomes = new Set();
    cols.forEach(c => { const k = c.nome.toLowerCase(); if (nomes.has(k)) throw erro(2705, "Os nomes de colunas em cada tabela devem ser exclusivos. O nome de coluna '" + c.nome + "' na tabela '" + nome + "' foi especificado mais de uma vez.", 'lote'); nomes.add(k); });
    if (cols.filter(c => c.ident).length > 1) throw erro(2744, "Várias colunas de identidade especificadas para a tabela '" + nome + "'. Somente uma coluna de identidade por tabela é permitida.", 'lote');
    const tab = { id: ctx.db.novoId(), nome, cols, linhas: [], pk: null, unicas: [], fks: [], checks: [], identAtual: null, ehVar: !!ehVar };
    adicionarRestricoes(ctx, tab, def.restr);
    return tab;
  }
  function adicionarRestricoes(ctx, tab, restr) {
    const base = tab.nome.replace(/^[#@]+/, '');
    for (const r of restr) {
      const cols = (r.cols || []).map(c => { const i = idxCol(tab, c); if (i < 0) throw erro(1911, "Nome de coluna '" + c + "' não existe na tabela de destino.", 'lote', { linha: r.linha }); return i; });
      if (r.tipo === 'PK') {
        if (tab.pk) throw erro(8110, "Não é possível adicionar várias restrições PRIMARY KEY à tabela '" + tab.nome + "'.", 'lote', { linha: r.linha });
        cols.forEach(ci => { if (tab.cols[ci].nulo && tab.cols[ci].notNullExplicito === false) {} tab.cols[ci].nulo = false; });
        tab.pk = { nome: r.nome || 'PK__' + base, cols };
      } else if (r.tipo === 'UQ') tab.unicas.push({ nome: r.nome || 'UQ__' + base + '__' + tab.cols[cols[0]].nome, cols });
      else if (r.tipo === 'CK') {
        validarCols(r.cond, esc([metaTabela(tab, null)], null, null));
        tab.checks.push({ nome: r.nome || 'CK__' + base + '__' + (r.col || 'tabela'), cond: r.cond, col: r.col || null });
      } else if (r.tipo === 'FK') {
        if (tab.ehVar) throw naoSuportado('FOREIGN KEY em variável de tabela', r.linha);
        const pai = r.ref.toLowerCase() === tab.nome.toLowerCase() ? tab : ctx.db.tabelas.get(r.ref.toLowerCase());
        const nomeFk = r.nome || 'FK__' + base + '__' + tab.cols[cols[0]].nome;
        if (!pai) throw erro(1767, "A chave estrangeira '" + nomeFk + "' faz referência à tabela inválida '" + r.ref + "'.", 'lote', { linha: r.linha });
        let refCols;
        if (r.refCols) refCols = r.refCols.map(c => { const i = idxCol(pai, c); if (i < 0) throw erro(1770, "A coluna da chave estrangeira '" + c + "' faz referência a uma coluna inválida na tabela referenciada '" + pai.nome + "'.", 'lote', { linha: r.linha }); return i; });
        else if (pai.pk) refCols = pai.pk.cols.slice();
        else refCols = null;
        const chaveOk = refCols && [pai.pk].concat(pai.unicas).some(k => k && k.cols.length === refCols.length && k.cols.every((c, i) => c === refCols[i]));
        if (!chaveOk) throw erro(1776, "Não há chaves primárias ou candidatas na tabela referenciada '" + pai.nome + "' que correspondam à lista de colunas de referência na chave estrangeira '" + nomeFk + "'.", 'lote', { linha: r.linha });
        if (refCols.length !== cols.length) throw erro(8139, 'O número de colunas referenciadas na chave estrangeira difere do número de colunas referenciadas.', 'lote', { linha: r.linha });
        tab.fks.push({ nome: nomeFk, cols, ref: pai.nome, refCols, onDelete: r.onDelete, onUpdate: r.onUpdate });
      }
    }
  }

  function convColuna(v, col, tab, ctx, op) {
    if (v === null) return null;
    if (ehStr(col.t) && col.t.n > 0) {
      const s = ehStr(v.t) ? v.v : paraTexto(v);
      if (s.replace(/ +$/, '').length > col.t.n) {
        const e = erro(2628, "Dados de cadeia ou binários seriam truncados na tabela '" + ctx.db.nome + '.dbo.' + tab.nome + "', coluna '" + col.nome + "'. Valor truncado: '" + s.slice(0, col.t.n) + "'.", 'stmt');
        e.dica = 'A coluna ' + col.nome + ' aceita no máximo ' + col.t.n + ' caracteres.';
        throw e;
      }
    }
    try { return conv(v, col.t); }
    catch (e) {
      if (e instanceof ErroSQL && e.num === 529) throw erro(206, 'Conflito de tipo de operando: ' + v.t.b + ' é incompatível com ' + col.t.b, 'lote');
      throw e;
    }
  }

  function validarLinhas(ctx, tab, novas, op, removidas) {
    for (const r of novas) {
      tab.cols.forEach((c, i) => {
        if (r[i] === null && !c.nulo) {
          const e = erro(515, "Não é possível inserir o valor NULL na coluna '" + c.nome + "', tabela '" + ctx.db.nome + '.dbo.' + tab.nome + "'; a coluna não permite nulos. Falha em " + op + '.', 'stmt');
          throw e;
        }
      });
      for (const ck of tab.checks) {
        if (evalBool(ck.cond, esc([metaTabela(tab, null)], [r], null), ctx) === false)
          throw erro(547, 'A instrução ' + op + ' conflitou com a restrição do CHECK "' + ck.nome + '". O conflito ocorreu no banco de dados "' + ctx.db.nome + '", tabela "dbo.' + tab.nome + '"' + (ck.col ? ", column '" + ck.col + "'" : '') + '.', 'stmt');
      }
    }
    for (const k of [tab.pk].concat(tab.unicas)) {
      if (!k) continue;
      const vistos = new Set();
      for (const r of tab.linhas) if (!removidas || !removidas.has(r)) vistos.add(chaveLinha(r, k.cols));
      for (const r of novas) {
        const ch = chaveLinha(r, k.cols);
        if (vistos.has(ch)) {
          const valores = k.cols.map(ci => (r[ci] === null ? '<NULL>' : paraTexto(r[ci]))).join(', ');
          throw erro(2627, 'Violação da restrição ' + (k === tab.pk ? 'PRIMARY KEY' : 'UNIQUE KEY') + " '" + k.nome + "'. Não é possível inserir a chave duplicada no objeto 'dbo." + tab.nome + "'. O valor de chave duplicada é (" + valores + ').', 'stmt');
        }
        vistos.add(ch);
      }
    }
    for (const fk of tab.fks) {
      const pai = ctx.db.tabelas.get(fk.ref.toLowerCase());
      if (!pai) continue;
      const chaves = new Set(pai.linhas.filter(r => !(pai === tab && removidas && removidas.has(r))).map(r => chaveLinha(r, fk.refCols)));
      if (pai === tab) novas.forEach(r => chaves.add(chaveLinha(r, fk.refCols)));
      for (const r of novas) {
        if (fk.cols.some(ci => r[ci] === null)) continue;
        if (!chaves.has(chaveLinha(r, fk.cols))) {
          const e = erro(547, 'A instrução ' + op + ' conflitou com a restrição do FOREIGN KEY "' + fk.nome + '". O conflito ocorreu no banco de dados "' + ctx.db.nome + '", tabela "dbo.' + pai.nome + '"' + (fk.refCols.length === 1 ? ", column '" + pai.cols[fk.refCols[0]].nome + "'" : '') + '.', 'stmt');
          e.dica = 'O valor ' + fk.cols.map(ci => paraTexto(r[ci])).join(', ') + ' não existe em ' + pai.nome + '.';
          throw e;
        }
      }
    }
  }
  function referenciasA(ctx, tab) {
    const out = [];
    for (const t of ctx.db.tabelas.values()) for (const fk of t.fks) if (fk.ref.toLowerCase() === tab.nome.toLowerCase()) out.push({ filho: t, fk });
    return out;
  }
  /** Linhas de tab vão sumir (DELETE) ou mudar de chave (UPDATE). Aplica NO ACTION / CASCADE / SET NULL. */
  function checarPai(ctx, tab, velhas, op, novaDe) {
    for (const { filho, fk } of referenciasA(ctx, tab)) {
      const sumindo = new Set();
      for (const r of velhas) {
        const k = chaveLinha(r, fk.refCols);
        if (novaDe && chaveLinha(novaDe.get(r), fk.refCols) === k) continue;
        sumindo.add(k);
      }
      if (novaDe) for (const n of novaDe.values()) sumindo.delete(chaveLinha(n, fk.refCols));
      if (!sumindo.size) continue;
      const afetados = filho.linhas.filter(fr => !fk.cols.some(ci => fr[ci] === null) && sumindo.has(chaveLinha(fr, fk.cols)) && !(filho === tab && velhas.indexOf(fr) >= 0));
      if (!afetados.length) continue;
      const acao = op === 'DELETE' ? fk.onDelete : fk.onUpdate;
      if (acao === 'CASCADE' && op === 'DELETE') {
        checarPai(ctx, filho, afetados, 'DELETE', null);
        afetados.forEach(r => removerLinha(ctx, filho, r));
      } else if (acao === 'SET NULL') {
        afetados.forEach(r => { const n = r.slice(); fk.cols.forEach(ci => { if (!filho.cols[ci].nulo) throw erro(515, "Não é possível inserir o valor NULL na coluna '" + filho.cols[ci].nome + "'.", 'stmt'); n[ci] = null; }); trocarLinha(ctx, filho, r, n); });
      } else {
        throw erro(547, 'A instrução ' + op + ' conflitou com a restrição do REFERENCE "' + fk.nome + '". O conflito ocorreu no banco de dados "' + ctx.db.nome + '", tabela "dbo.' + filho.nome + '"' + (fk.cols.length === 1 ? ", column '" + filho.cols[fk.cols[0]].nome + "'" : '') + '.', 'stmt',
          { dica: 'Há ' + afetados.length + ' linha(s) em ' + filho.nome + ' que dependem desta linha de ' + tab.nome + '.' });
      }
    }
  }
  function inserirLinha(ctx, tab, r) { tab.linhas.push(r); if (!tab.ehVar) ctx.db.log.push(() => { const i = tab.linhas.lastIndexOf(r); if (i >= 0) tab.linhas.splice(i, 1); }); }
  function removerLinha(ctx, tab, r) { const i = tab.linhas.indexOf(r); if (i < 0) return; tab.linhas.splice(i, 1); if (!tab.ehVar) ctx.db.log.push(() => tab.linhas.splice(Math.min(i, tab.linhas.length), 0, r)); }
  function trocarLinha(ctx, tab, velha, nova) { const i = tab.linhas.indexOf(velha); if (i < 0) return; tab.linhas[i] = nova; if (!tab.ehVar) ctx.db.log.push(() => { const j = tab.linhas.indexOf(nova); if (j >= 0) tab.linhas[j] = velha; }); }
  function proxIdent(tab, col) { const v = tab.identAtual === null || tab.identAtual === undefined ? col.ident.seed : tab.identAtual + col.ident.inc; tab.identAtual = v; return v; }

  // =====================================================================
  //  DML
  // =====================================================================
  function execInsert(st, ctx) {
    const tab = obterTabela(st.tabela, ctx, true);
    const identOn = ctx.run.identityInsert === tab.nome.toLowerCase();
    let idxs;
    if (st.cols) {
      const vistos = new Set();
      idxs = st.cols.map(c => {
        const i = idxCol(tab, c);
        if (i < 0) throw erro(207, "Nome de coluna '" + c + "' inválido.", 'lote');
        if (vistos.has(i)) throw erro(264, "O nome de coluna '" + c + "' está especificado mais de uma vez na cláusula SET ou na lista de colunas de um INSERT.", 'lote');
        vistos.add(i);
        if (tab.cols[i].ident && !identOn) {
          const e = erro(544, "Não é possível inserir um valor explícito na coluna de identidade da tabela '" + tab.nome + "' quando IDENTITY_INSERT está definido como OFF.", 'stmt');
          e.dica = 'A coluna ' + tab.cols[i].nome + ' é IDENTITY: o banco gera o valor. Tire-a da lista de colunas do INSERT.';
          throw e;
        }
        return i;
      });
    } else {
      if (identOn) throw erro(8101, "Um valor explícito para a coluna de identidade da tabela '" + tab.nome + "' só pode ser especificado quando uma lista de colunas é usada e IDENTITY_INSERT está ON.", 'stmt');
      idxs = tab.cols.map((c, i) => i).filter(i => !tab.cols[i].ident);
    }
    let fonte;
    if (st.padrao) { fonte = [[]]; idxs = []; }
    else if (st.valores) {
      fonte = st.valores.map(l => {
        if (l.length > idxs.length) throw erro(110, 'Há menos colunas na instrução INSERT do que valores especificados na cláusula VALUES. O número de valores na cláusula VALUES deve corresponder ao número de colunas especificadas na instrução INSERT.', 'lote');
        if (l.length < idxs.length) {
          const e = erro(109, 'Há mais colunas na instrução INSERT do que valores especificados na cláusula VALUES. O número de valores na cláusula VALUES deve corresponder ao número de colunas especificadas na instrução INSERT.', 'lote');
          if (!st.cols) e.dica = 'Sem lista de colunas, o INSERT espera valores para todas as colunas (exceto IDENTITY): ' + idxs.map(i => tab.cols[i].nome).join(', ') + '.';
          throw e;
        }
        return l.map(e => (e.k === 'padrao' ? PADRAO : evalE(e, null, ctx)));
      });
    } else if (st.q) {
      const r = consulta(st.q, ctx, null);
      if (r.cols.length > idxs.length) throw erro(121, 'A lista de seleção da instrução INSERT contém mais itens do que a lista de inserção. O número de valores de SELECT deve corresponder ao número de colunas de INSERT.', 'lote');
      if (r.cols.length < idxs.length) throw erro(120, 'A lista de seleção da instrução INSERT contém menos itens do que a lista de inserção. O número de valores de SELECT deve corresponder ao número de colunas de INSERT.', 'lote');
      fonte = r.linhas;
      avisoNulos(ctx);
    } else {
      const ant = ctx.run.capturar;
      ctx.run.capturar = [];
      try { execExec(st.exec, ctx); } finally { var cap = ctx.run.capturar; ctx.run.capturar = ant; }
      fonte = [];
      cap.forEach(r => { if (r.cols.length !== idxs.length) throw erro(213, 'O nome da coluna ou o número de valores fornecidos não corresponde à definição da tabela.', 'stmt'); fonte.push(...r.linhas); });
    }
    const novas = fonte.map(vals => {
      passo(ctx);
      const row = new Array(tab.cols.length).fill(null);
      const definido = new Array(tab.cols.length).fill(false);
      idxs.forEach((ci, j) => { const v = vals[j]; if (v === PADRAO) return; row[ci] = convColuna(v, tab.cols[ci], tab, ctx, 'INSERT'); definido[ci] = true; });
      tab.cols.forEach((c, ci) => {
        if (definido[ci]) return;
        if (c.ident) row[ci] = IDENT_PEND;
        else if (c.padrao) row[ci] = convColuna(evalE(c.padrao, null, ctx), c, tab, ctx, 'INSERT');
      });
      return row;
    });
    if (!tab.ehVar && gatilhosDe(ctx, tab, 'INSERT', 'INSTEAD').length) {
      dispararGatilhos(ctx, tab, 'INSERT', 'INSTEAD', novas.map(r => r.map(v => (v === IDENT_PEND ? null : v))), [], null);
      ctx.run.rowcount = novas.length; afetadas(ctx, novas.length);
      return;
    }
    for (const r of novas) r.forEach((v, ci) => {
      if (v === IDENT_PEND) { r[ci] = V(tab.cols[ci].t, proxIdent(tab, tab.cols[ci])); ctx.run.identidade = r[ci].v; ctx.identEscopo = r[ci].v; }
      else if (identOn && tab.cols[ci].ident && v !== null) { if (tab.identAtual === null || v.v > tab.identAtual) tab.identAtual = v.v; ctx.run.identidade = v.v; ctx.identEscopo = v.v; }
    });
    validarLinhas(ctx, tab, novas, 'INSERT', null);
    novas.forEach(r => inserirLinha(ctx, tab, r));
    if (!tab.ehVar) dispararGatilhos(ctx, tab, 'INSERT', 'AFTER', novas, [], null);
    ctx.run.rowcount = novas.length;
    afetadas(ctx, novas.length);
  }

  function alvoDml(st, ctx) {
    if (!st.from) {
      const tab = obterTabela(st.alvo, ctx, true);
      return { tab, fontes: { meta: [metaTabela(tab, null)], linhas: tab.linhas.map(r => [r]) }, ti: 0 };
    }
    const fontes = avaliarFrom(st.from, ctx, null);
    const a = st.alvo.toLowerCase();
    let ti = fontes.meta.findIndex(m => m.alias && m.alias.toLowerCase() === a);
    if (ti < 0) ti = fontes.meta.findIndex(m => !m.alias && m.nome.toLowerCase() === a);
    if (ti < 0) ti = fontes.meta.findIndex(m => m.tab && m.nome.toLowerCase() === a);
    if (ti < 0) throw erro(0, 'O alvo "' + st.alvo + '" não aparece no FROM. Use o mesmo nome ou apelido do FROM (ex.: UPDATE t SET ... FROM TABELA t ...).', 'lote');
    const m = fontes.meta[ti];
    if (!m.tab) throw erro(4405, "A exibição ou função '" + m.nome + "' não é atualizável.", 'lote');
    if (m.tab.pseudo) throw erro(286, 'As tabelas lógicas INSERTED e DELETED não podem ser atualizadas.', 'lote');
    return { tab: m.tab, fontes, ti };
  }

  function execUpdate(st, ctx) {
    const { tab, fontes, ti } = alvoDml(st, ctx);
    const sc0 = esc(fontes.meta, null, null);
    const alvos = st.sets.map(s => {
      if (s.v && !s.col) { validarCols(s.e, sc0); return { v: s.v, op: s.op, e: s.e }; }
      const ci = idxCol(tab, s.col);
      if (ci < 0) throw erro(207, "Nome de coluna '" + s.col + "' inválido.", 'lote');
      if (tab.cols[ci].ident) throw erro(8102, "Não é possível atualizar a coluna de identidade '" + tab.cols[ci].nome + "'.", 'stmt');
      if (s.e.k !== 'padrao') validarCols(s.e, sc0);
      if (contemAgreg(s.e)) throw erro(157, 'Uma agregação não pode aparecer na lista de conjuntos de uma instrução UPDATE. Calcule antes numa subconsulta ou numa variável.', 'lote');
      return { ci, op: s.op, e: s.e, v: s.v };
    });
    if (st.where) validarCols(st.where, sc0);
    const vistos = new Set(), velhas = [], novas = [];
    for (const row of fontes.linhas) {
      passo(ctx);
      const sc = esc(fontes.meta, row, null);
      if (st.where && evalBool(st.where, sc, ctx) !== true) continue;
      const velha = row[ti];
      if (!velha || vistos.has(velha)) continue;
      vistos.add(velha);
      const nova = velha.slice();
      for (const a of alvos) {
        if (a.ci === undefined) { atribuirVar(ctx, a.v, a.op, evalE(a.e, sc, ctx)); continue; }
        let v = a.e.k === 'padrao' ? (tab.cols[a.ci].padrao ? evalE(tab.cols[a.ci].padrao, null, ctx) : null) : evalE(a.e, sc, ctx);
        if (a.op !== '=') v = aritm(a.op[0], velha[a.ci], v);
        nova[a.ci] = convColuna(v, tab.cols[a.ci], tab, ctx, 'UPDATE');
        if (a.v) atribuirVar(ctx, a.v, '=', nova[a.ci]);
      }
      velhas.push(velha); novas.push(nova);
    }
    const cols = new Set(alvos.filter(a => a.ci !== undefined).map(a => tab.cols[a.ci].nome.toLowerCase()));
    if (!tab.ehVar && gatilhosDe(ctx, tab, 'UPDATE', 'INSTEAD').length) {
      dispararGatilhos(ctx, tab, 'UPDATE', 'INSTEAD', novas, velhas, cols);
      ctx.run.rowcount = novas.length; afetadas(ctx, novas.length);
      return;
    }
    validarLinhas(ctx, tab, novas, 'UPDATE', new Set(velhas));
    if (!tab.ehVar) { const mapa = new Map(); velhas.forEach((v, i) => mapa.set(v, novas[i])); checarPai(ctx, tab, velhas, 'UPDATE', mapa); }
    velhas.forEach((v, i) => trocarLinha(ctx, tab, v, novas[i]));
    if (!tab.ehVar) dispararGatilhos(ctx, tab, 'UPDATE', 'AFTER', novas, velhas, cols);
    ctx.run.rowcount = novas.length;
    afetadas(ctx, novas.length);
  }

  function execDelete(st, ctx) {
    const { tab, fontes, ti } = alvoDml(st, ctx);
    if (st.where) validarCols(st.where, esc(fontes.meta, null, null));
    const vistos = new Set(), velhas = [];
    for (const row of fontes.linhas) {
      passo(ctx);
      if (st.where && evalBool(st.where, esc(fontes.meta, row, null), ctx) !== true) continue;
      const r = row[ti];
      if (!r || vistos.has(r)) continue;
      vistos.add(r); velhas.push(r);
    }
    if (!tab.ehVar && gatilhosDe(ctx, tab, 'DELETE', 'INSTEAD').length) {
      dispararGatilhos(ctx, tab, 'DELETE', 'INSTEAD', [], velhas, null);
      ctx.run.rowcount = velhas.length; afetadas(ctx, velhas.length);
      return;
    }
    if (!tab.ehVar) checarPai(ctx, tab, velhas, 'DELETE', null);
    velhas.forEach(r => removerLinha(ctx, tab, r));
    if (!tab.ehVar) dispararGatilhos(ctx, tab, 'DELETE', 'AFTER', [], velhas, null);
    ctx.run.rowcount = velhas.length;
    afetadas(ctx, velhas.length);
  }

  function execTruncate(st, ctx) {
    const tab = obterTabela(st.tabela, ctx, true);
    if (referenciasA(ctx, tab).some(r => r.filho !== tab)) throw erro(4712, "Não é possível truncar a tabela '" + tab.nome + "' porque ela está sendo referenciada por uma restrição FOREIGN KEY.", 'stmt');
    tab.linhas.slice().forEach(r => removerLinha(ctx, tab, r));
    tab.identAtual = null;
  }

  // =====================================================================
  //  TRIGGERS
  // =====================================================================
  function gatilhosDe(ctx, tab, evento, momento) {
    const k = tab.nome.toLowerCase();
    return [...ctx.db.gatilhos.values()].filter(g => g.tabela === k && g.momento === momento && g.eventos.indexOf(evento) >= 0 && ctx.run.pilhaGat.indexOf(g.nome.toLowerCase()) < 0);
  }
  function dispararGatilhos(ctx, tab, evento, momento, ins, del, cols) {
    for (const g of gatilhosDe(ctx, tab, evento, momento)) {
      if (ctx.nivel + 1 > 32) throw erro(217, 'Nível máximo de aninhamento de procedimento armazenado, função, gatilho ou exibição excedido (limite 32).', 'lote');
      const pseudo = (nome, linhas) => ({ nome, cols: tab.cols, linhas: linhas.slice(), pk: null, unicas: [], fks: [], checks: [], pseudo: true, ehVar: true });
      const tctx = novoCtx(ctx.db, ctx.run, ctx, { nivel: ctx.nivel + 1, proc: g.nome, gat: { tab, ins: pseudo('INSERTED', ins), del: pseudo('DELETED', del), cols: cols || new Set(), evento } });
      ctx.run.pilhaGat.push(g.nome.toLowerCase());
      const nocount = ctx.run.nocount;
      ctx.run.rowcount = Math.max(ins.length, del.length);
      try { execLista(g.corpo, tctx); }
      catch (e) {
        if (!(e instanceof ErroSQL) || e.fatal) throw e;
        if (!e.proc) e.proc = g.nome;
        if (ctx.db.trancount > 0) { ctx.db.desfazer(ctx.db.txMarca); ctx.db.trancount = 0; ctx.db.epoca++; }
        e.escopo = 'lote';
        throw e;
      } finally { ctx.run.pilhaGat.pop(); ctx.run.nocount = nocount; }
      if (tctx.fezRollback) throw erro(3609, 'A transação foi encerrada no gatilho. O lote foi anulado.', 'lote', { proc: g.nome, linha: tctx.linhaRollback || g.linha, origem: g.origem, nivel: 16 });
    }
  }

  // =====================================================================
  //  PROCEDURES E FUNÇÕES
  // =====================================================================
  function execExec(st, ctx) {
    const nomeL = st.nome.toLowerCase();
    if (nomeL === 'sp_helptext' || nomeL === 'sp_help' || nomeL === 'sp_columns' || nomeL === 'sp_tables') return procSistema(nomeL, st, ctx);
    const p = ctx.db.procs.get(nomeL);
    if (!p) {
      const e = erro(2812, "Não foi possível localizar o procedimento armazenado '" + st.nome + "'.", 'stmt');
      const outro = ctx.db.objeto(st.nome);
      if (outro) e.dica = st.nome + ' não é uma procedure.';
      throw e;
    }
    if (ctx.nivel + 1 > 32) {
      const e = erro(217, 'Nível máximo de aninhamento de procedimento armazenado, função, gatilho ou exibição excedido (limite 32).', 'lote');
      if (p.chamaASi) e.dica = 'A procedure ' + p.nome + ' chama a si mesma. Faltou um GO entre o fim do CREATE PROCEDURE e o EXEC? Sem o GO, o EXEC vira parte do corpo da procedure.';
      throw e;
    }
    const pctx = novoCtx(ctx.db, ctx.run, ctx, { nivel: ctx.nivel + 1, proc: p.nome });
    const porParam = new Map();
    let pos = 0, nomeado = false;
    for (const a of st.args) {
      let prm;
      if (a.param) {
        nomeado = true;
        prm = p.params.find(x => x.nome.toLowerCase() === a.param.toLowerCase());
        if (!prm) throw erro(8145, a.param + ' não é um parâmetro para o procedimento ' + p.nome + '.', 'stmt');
      } else {
        if (nomeado) throw erro(119, 'É necessário passar o número do parâmetro ' + (pos + 1) + ' e os parâmetros subsequentes como "@nome = valor". Depois que a forma "@nome = valor" for usada, todos os parâmetros subsequentes deverão ser passados dessa forma.', 'stmt');
        prm = p.params[pos++];
        if (!prm) throw erro(8144, 'O procedimento ou a função ' + p.nome + ' tem muitos argumentos especificados.', 'stmt');
      }
      porParam.set(prm, a);
    }
    for (const prm of p.params) {
      const a = porParam.get(prm);
      let val;
      if (!a || a.val.k === 'padrao') {
        if (prm.padrao === undefined) throw erro(201, "O procedimento ou a função '" + p.nome + "' espera o parâmetro '" + prm.nome + "', que não foi fornecido.", 'stmt');
        val = prm.padrao.val;
      } else val = evalE(a.val, null, ctx);
      let cv;
      try { cv = conv(val, prm.tipo); }
      catch (e) {
        if (e instanceof ErroSQL && [245, 8114, 241].indexOf(e.num) >= 0) throw erro(8114, 'Erro ao converter tipo de dados ' + val.t.b + ' em ' + nomeTipoMsg(prm.tipo) + '.', 'stmt', { dica: 'Valor ' + "'" + paraTexto(val) + "'" + ' passado para ' + prm.nome + ' (' + textoTipo(prm.tipo) + ').' });
        throw e;
      }
      pctx.vars.set(prm.nome.toLowerCase(), { t: prm.tipo, val: cv, decl: prm });
    }
    const nocount = ctx.run.nocount;
    let r;
    try { r = execLista(p.corpo, pctx); }
    finally { ctx.run.nocount = nocount; }
    for (const [prm, a] of porParam) {
      if (a.saida && prm.saida && a.val.k === 'var') atribuirVar(ctx, a.val.nome, '=', pctx.vars.get(prm.nome.toLowerCase()).val);
    }
    const status = r && r.sinal === 'return' && r.valor ? conv(r.valor, T_INT).v : 0;
    if (st.ret) atribuirVar(ctx, st.ret, '=', V(T_INT, status));
    return null;
  }
  function procSistema(nome, st, ctx) {
    const arg = st.args[0] ? paraTexto(evalE(st.args[0].val, null, ctx)) : null;
    if (nome === 'sp_helptext') {
      const o = arg && ctx.db.objeto(arg.split('.').pop());
      if (!o || !o.obj.fonte) throw erro(15009, "O objeto '" + arg + "' não existe no banco de dados '" + ctx.db.nome + "' ou é inválido para esta operação.", 'stmt');
      grade(ctx, { cols: [{ nome: 'Text', t: tVar(255) }], linhas: o.obj.fonte.split('\n').map(l => [tStr(l)]) }, st);
      return null;
    }
    if (nome === 'sp_tables' || !arg) {
      const linhas = [];
      for (const t of ctx.db.tabelas.values()) linhas.push([tStr(t.nome), tStr('tabela')]);
      for (const v of ctx.db.views.values()) linhas.push([tStr(v.nome), tStr('view')]);
      for (const p of ctx.db.procs.values()) linhas.push([tStr(p.nome), tStr('procedure')]);
      for (const g of ctx.db.gatilhos.values()) linhas.push([tStr(g.nome), tStr('trigger em ' + g.tabelaNome)]);
      for (const f of ctx.db.funcoes.values()) linhas.push([tStr(f.nome), tStr('função')]);
      grade(ctx, { cols: [{ nome: 'Name', t: tVar(128) }, { nome: 'Object_type', t: tVar(40) }], linhas }, st);
      return null;
    }
    const t = obterTabela(arg.split('.').pop(), ctx, false);
    grade(ctx, {
      cols: [{ nome: 'Column_name', t: tVar(128) }, { nome: 'Type', t: tVar(40) }, { nome: 'Nullable', t: tVar(3) }, { nome: 'Identity', t: tVar(3) }],
      linhas: t.cols.map(c => [tStr(c.nome), tStr(textoTipo(c.t)), tStr(c.nulo ? 'yes' : 'no'), tStr(c.ident ? 'yes' : 'no')])
    }, st);
    const restr = [];
    if (t.pk) restr.push([tStr('PRIMARY KEY'), tStr(t.pk.nome), tStr(t.pk.cols.map(i => t.cols[i].nome).join(', '))]);
    t.unicas.forEach(u => restr.push([tStr('UNIQUE'), tStr(u.nome), tStr(u.cols.map(i => t.cols[i].nome).join(', '))]));
    t.fks.forEach(f => restr.push([tStr('FOREIGN KEY'), tStr(f.nome), tStr(f.cols.map(i => t.cols[i].nome).join(', ') + ' → ' + f.ref)]));
    t.checks.forEach(c => restr.push([tStr('CHECK'), tStr(c.nome), tStr(c.col || '')]));
    if (restr.length) grade(ctx, { cols: [{ nome: 'constraint_type', t: tVar(20) }, { nome: 'constraint_name', t: tVar(128) }, { nome: 'constraint_keys', t: tVar(200) }], linhas: restr }, st);
    return null;
  }

  function ctxFuncao(f, args, ctx) {
    if (ctx.nivel + 1 > 32) throw erro(217, 'Nível máximo de aninhamento excedido (limite 32).', 'lote');
    if (args.length !== f.params.length) throw erro(313, 'Um número insuficiente de argumentos foi fornecido para o procedimento ou a função dbo.' + f.nome + '.', 'stmt');
    const fctx = novoCtx(ctx.db, ctx.run, ctx, { nivel: ctx.nivel + 1, proc: f.nome, emFuncao: true, gat: null });
    f.params.forEach((p, i) => {
      let v = args[i];
      if (v === PADRAO) { if (p.padrao === undefined) throw erro(313, 'Um número insuficiente de argumentos foi fornecido para a função dbo.' + f.nome + '.', 'stmt'); v = p.padrao.val; }
      fctx.vars.set(p.nome.toLowerCase(), { t: p.tipo, val: conv(v, p.tipo), decl: p });
    });
    return fctx;
  }
  function chamarUDF(f, args, ctx) {
    const fctx = ctxFuncao(f, args, ctx);
    const r = execLista(f.corpo, fctx);
    if (!r || r.sinal !== 'return') throw erro(455, 'A última instrução incluída em uma função deve ser uma instrução RETURN.', 'stmt');
    return r.valor === null ? null : conv(r.valor, f.ret);
  }

  // =====================================================================
  //  DDL
  // =====================================================================
  function criarModulo(st, ctx) {
    const db = ctx.db;
    const k = st.nome.toLowerCase();
    const mapa = st.k === 'cproc' ? db.procs : st.k === 'cgat' ? db.gatilhos : st.k === 'cview' ? db.views : db.funcoes;
    const existe = mapa.get(k);
    const rotulo = { cproc: 'PROCEDURE', cgat: 'TRIGGER', cview: 'VIEW', cfunc: 'FUNCTION' }[st.k];
    if (st.modo === 'alter' && !existe) throw erro(208, "Nome de objeto '" + st.nome + "' inválido. (ALTER " + rotulo + ' exige que o objeto já exista; use CREATE ou CREATE OR ALTER.)', 'lote');
    if (st.modo === 'create' && db.objeto(st.nome)) throw erroExiste(st.nome);
    if (st.modo !== 'create' && !existe && db.objeto(st.nome)) throw erroExiste(st.nome);
    const params = st.params || [];
    const nomesP = new Set();
    params.forEach(p => { const n = p.nome.toLowerCase(); if (nomesP.has(n)) throw erro(134, "O nome da variável '" + p.nome + "' já foi declarado.", 'lote'); nomesP.add(n); });
    if (st.corpo) checarVariaveis(st.corpo, nomesP);
    if (st.q) checarVariaveis([st.q], nomesP);
    const obj = { id: existe ? existe.id : db.novoId(), nome: st.nome, fonte: st.fonte, linha: st.linha, origem: st.origem };
    if (st.k === 'cproc') {
      Object.assign(obj, { params, corpo: st.corpo });
      obj.chamaASi = (function busca(n) { if (!n || typeof n !== 'object') return false; if (Array.isArray(n)) return n.some(busca); if (n.k === 'exec' && n.nome && n.nome.toLowerCase() === k) return true; return Object.keys(n).some(x => x !== 'q' && typeof n[x] === 'object' && busca(n[x])); })(st.corpo);
      avisarCorpo(ctx, st, 'procedure');
    } else if (st.k === 'cgat') {
      const tab = db.tabelas.get(st.tabela.toLowerCase());
      if (!tab) {
        const e = erro(8197, "O objeto '" + st.tabela + "' não existe ou é inválido para esta operação.", 'lote');
        if (db.views.has(st.tabela.toLowerCase())) e.dica = 'Triggers em VIEW não são suportados pelo simulador.';
        throw e;
      }
      if (st.momento === 'INSTEAD') for (const g of db.gatilhos.values()) if (g.tabela === tab.nome.toLowerCase() && g.momento === 'INSTEAD' && g.nome.toLowerCase() !== k && g.eventos.some(e => st.eventos.indexOf(e) >= 0))
        throw erro(2111, "Não é possível criar o gatilho '" + st.nome + "' em '" + tab.nome + "' porque já existe um gatilho INSTEAD OF " + g.eventos.join('/') + ' nesse objeto.', 'lote');
      Object.assign(obj, { tabela: tab.nome.toLowerCase(), tabelaNome: tab.nome, momento: st.momento, eventos: st.eventos, corpo: st.corpo });
      avisarCorpo(ctx, st, 'trigger');
    } else if (st.k === 'cview') Object.assign(obj, { q: st.q, cols: st.cols });
    else {
      Object.assign(obj, { params, tabela: !!st.tabela, q: st.q, ret: st.ret, corpo: st.corpo });
      if (st.corpo) {
        (function busca(n) {
          if (!n || typeof n !== 'object') return;
          if (Array.isArray(n)) return n.forEach(busca);
          const proib = { print: 'PRINT', exec: 'EXECUTE', insert: 'INSERT', update: 'UPDATE', delete: 'DELETE', raiserror: 'RAISERROR', throw: 'THROW', begintran: 'BEGIN TRANSACTION', rollback: 'ROLLBACK' };
          if (proib[n.k] && !((n.k === 'insert' && String(n.tabela)[0] === '@') || ((n.k === 'update' || n.k === 'delete') && String(n.alvo)[0] === '@')))
            throw erro(443, "Uso inválido de um operador de efeito colateral '" + proib[n.k] + "' em uma função.", 'lote', { linha: n.linha });
          Object.keys(n).forEach(x => { if (x !== 'q' && typeof n[x] === 'object') busca(n[x]); });
        })(st.corpo);
      }
    }
    setObj(ctx, mapa, k, obj);
  }
  function avisarCorpo(ctx, st, tipo) {
    const c = st.corpo;
    if (c.length >= 2 && c[0].k === 'bloco') {
      const resto = c.slice(1).filter(s => s.k !== 'nada');
      if (resto.length) dica(ctx, 'Atenção: as instruções a partir da linha ' + resto[0].linha + ' (depois do END) fazem parte do corpo de ' + st.nome + ', porque não há GO. Se eram testes, coloque uma linha só com GO antes delas.');
    }
    if (tipo === 'procedure' && c.length && c[c.length - 1].k === 'exec' && c[c.length - 1].nome.toLowerCase() === st.nome.toLowerCase() && !(c.length >= 2 && c[0].k === 'bloco'))
      dica(ctx, 'Atenção: o EXEC ' + st.nome + ' da linha ' + c[c.length - 1].linha + ' ficou dentro da própria procedure (faltou GO antes dele).');
  }

  function execDrop(st, ctx) {
    const db = ctx.db;
    const mapa = { tabela: db.tabelas, proc: db.procs, gat: db.gatilhos, view: db.views, func: db.funcoes, indice: null }[st.tipo];
    for (const nome of st.nomes) {
      if (!mapa) continue;
      const k = nome.toLowerCase();
      if (!mapa.has(k)) {
        if (st.seExiste) continue;
        const rot = { tabela: 'a tabela', proc: 'o procedimento', gat: 'o gatilho', view: 'a exibição', func: 'a função' }[st.tipo];
        throw erro(3701, 'Não é possível descartar ' + rot + " '" + nome + "' porque ele não existe ou você não tem permissão.", 'stmt');
      }
      if (st.tipo === 'tabela') {
        const t = mapa.get(k);
        const refs = referenciasA(ctx, t).filter(r => r.filho !== t);
        if (refs.length) throw erro(3726, "Não foi possível descartar o objeto '" + t.nome + "' porque ele é referenciado por uma restrição FOREIGN KEY (" + refs[0].fk.nome + ' em ' + refs[0].filho.nome + ').', 'stmt');
        for (const [gk, g] of db.gatilhos) if (g.tabela === k) setObj(ctx, db.gatilhos, gk, undefined);
      }
      setObj(ctx, mapa, k, undefined);
    }
  }

  function execAlterTable(st, ctx) {
    const db = ctx.db;
    const ant = obterTabela(st.nome, ctx, true);
    const t = Object.assign({}, ant, { cols: ant.cols.slice(), linhas: ant.linhas.slice(), unicas: ant.unicas.slice(), fks: ant.fks.slice(), checks: ant.checks.slice() });
    if (st.add) {
      for (const c of st.add.cols) {
        if (idxCol(t, c.nome) >= 0) throw erro(2705, "Os nomes de colunas em cada tabela devem ser exclusivos. O nome de coluna '" + c.nome + "' na tabela '" + t.nome + "' foi especificado mais de uma vez.", 'lote');
        const col = { nome: c.nome, t: c.tipo, nulo: c.nulo, ident: c.ident, padrao: c.padrao };
        if (!col.nulo && !col.padrao && !col.ident && t.linhas.length) throw erro(4901, "ALTER TABLE só permite que sejam adicionadas colunas que podem conter nulos, ou que tenham uma definição DEFAULT especificada, ou que a coluna que está sendo adicionada seja uma coluna de identidade ou de carimbo de data/hora, ou ainda, se nenhuma das condições anteriores for satisfeita, a tabela deverá estar vazia para permitir a adição dessa coluna. A coluna '" + c.nome + "' não pode ser adicionada à tabela não vazia '" + t.nome + "' porque ela não satisfaz essas condições.", 'stmt');
        t.cols.push(col);
        t.linhas = t.linhas.map(r => r.concat([col.ident ? V(col.t, proxIdent(t, col)) : col.padrao ? conv(evalE(col.padrao, null, ctx), col.t) : null]));
      }
      adicionarRestricoes(ctx, t, st.add.restr);
      if (st.add.restr.length) validarLinhas(ctx, t, t.linhas, 'ALTER TABLE', new Set(t.linhas));
    } else if (st.dropCols) {
      for (const c of st.dropCols) {
        const i = idxCol(t, c);
        if (i < 0) throw erro(4924, "ALTER TABLE DROP COLUMN falhou porque a coluna '" + c + "' não existe na tabela '" + t.nome + "'.", 'stmt');
        if ((t.pk && t.pk.cols.indexOf(i) >= 0) || t.fks.some(f => f.cols.indexOf(i) >= 0)) throw erro(5074, "O objeto de restrição depende da coluna '" + c + "'.", 'stmt');
        t.cols.splice(i, 1);
        t.linhas = t.linhas.map(r => r.filter((_, j) => j !== i));
        const ajusta = cs => cs.map(x => (x > i ? x - 1 : x));
        if (t.pk) t.pk = Object.assign({}, t.pk, { cols: ajusta(t.pk.cols) });
        t.unicas = t.unicas.map(u => Object.assign({}, u, { cols: ajusta(u.cols) }));
        t.fks = t.fks.map(f => Object.assign({}, f, { cols: ajusta(f.cols) }));
      }
    } else if (st.dropRestr) {
      const n = st.dropRestr.toLowerCase();
      if (t.pk && t.pk.nome.toLowerCase() === n) t.pk = null;
      else {
        const antes = t.unicas.length + t.fks.length + t.checks.length;
        t.unicas = t.unicas.filter(x => x.nome.toLowerCase() !== n); t.fks = t.fks.filter(x => x.nome.toLowerCase() !== n); t.checks = t.checks.filter(x => x.nome.toLowerCase() !== n);
        if (antes === t.unicas.length + t.fks.length + t.checks.length) throw erro(3728, "'" + st.dropRestr + "' não é uma restrição.", 'stmt');
      }
    }
    setObj(ctx, db.tabelas, st.nome.toLowerCase(), t);
  }

  // =====================================================================
  //  API
  // =====================================================================
  /** Cria um banco a partir de um script (o "banco do cenário"). Lança Error se o script tiver erros. */
  function criarBanco(nome, script, opcoes) {
    const db = new Banco(nome);
    if (script) {
      const r = db.executar([{ texto: script, origem: 'banco' }], Object.assign({ limitePassos: 2000000 }, opcoes || {}));
      const erros = r.saidas.filter(s => s.tipo === 'erro');
      if (erros.length) throw new Error('Erro no script do banco: linha ' + erros[0].linha + ': ' + erros[0].texto);
    }
    db.log.length = 0; db.trancount = 0;
    return db;
  }
  /** Formata as saídas como texto (estilo da aba Mensagens do SSMS), útil para relatórios e para o LLM. */
  function saidasComoTexto(saidas, maxLinhas) {
    const out = [];
    for (const s of saidas) {
      if (s.tipo === 'grade') {
        const larg = s.colunas.map((c, i) => Math.min(40, Math.max((c || '(Nenhum nome de coluna)').length, ...s.linhas.map(l => String(l[i] === null ? 'NULL' : l[i]).length))));
        const lin = vals => vals.map((v, i) => String(v === null ? 'NULL' : v).slice(0, 40).padEnd(larg[i])).join(' | ');
        out.push(lin(s.colunas.map(c => c || '(Nenhum nome de coluna)')));
        out.push(larg.map(w => '-'.repeat(w)).join('-+-'));
        s.linhas.slice(0, maxLinhas || 50).forEach(l => out.push(lin(l)));
        if (s.total > (maxLinhas || 50)) out.push('… (' + s.total + ' linhas no total)');
      } else if (s.tipo === 'erro') {
        out.push('Msg ' + s.num + ', Nível ' + s.nivel + ', Estado ' + s.estado + (s.proc ? ', Procedimento ' + s.proc : '') + (s.linha ? ', Linha ' + s.linha : '') + (s.origem && s.origem !== 'resposta' ? ' (' + s.origem + ')' : ''));
        out.push(s.texto);
      } else if (s.tipo === 'dica') out.push('[simulador] ' + s.texto);
      else out.push(s.texto);
    }
    return out.join('\n');
  }

  const TSQL = { criarBanco, Banco, saidasComoTexto, ErroSQL, versao: '1.0',
    _interno: { lexar, Parser, dividirLotes, conv, cmp, paraTexto, paraGrade, V, tVar, tDec, T_INT } };
  if (typeof module !== 'undefined' && module.exports) module.exports = TSQL;
  else raiz.TSQL = TSQL;
})(typeof window !== 'undefined' ? window : this);
