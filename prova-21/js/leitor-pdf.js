/* Leitor de PDF embutido na prova (pdf.js).
 * As páginas são desenhadas em <canvas>: não há texto selecionável, botão de baixar nem de imprimir.
 * Recursos: lista de documentos, rolagem contínua, ir para a página, zoom, ajustar à largura,
 * busca com destaque e modo compacto (painel ao lado da questão). */
(function () {
  'use strict';
  const { h } = P;

  /** Normaliza para busca: minúsculas, sem acentos, espaços simples. */
  const nb = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();

  /**
   * docs: [{ titulo, arquivo }]
   * opts: { onAlternarLado: fn }  → mostra o botão "ao lado da questão"
   * Retorna { el, setCompacto(bool), relayout(), prefetch() }
   */
  P.LeitorPDF = function (docs, opts) {
    opts = opts || {};
    const lib = window.pdfjsLib;
    lib.GlobalWorkerOptions.workerSrc = 'vendor/pdfjs/pdf.worker.min.js';

    const estado = docs.map(d => ({ d, pdf: null, carregando: null, tamanhos: [], textos: null, escala: 'largura', pagina: 1, offset: 0 }));
    let atual = null;          // índice do documento aberto
    let escalaEfetiva = 1;
    let busca = { termo: '', paginas: [], pos: -1 };
    let compacto = false;
    const renderizando = new Map();
    let travaPosicao = false;   // posição já guardada antes de mover o leitor de lugar
    let modoTexto = !!opts.modoTexto;

    // ---------- DOM ----------
    const listaDocs = h('div', { class: 'leitor-lista' });
    const selDoc = h('select', { class: 'leitor-sel', 'aria-label': 'Documento' }, docs.map((d, i) => h('option', { value: String(i) }, d.titulo)));
    selDoc.addEventListener('change', () => abrir(Number(selDoc.value)));
    const inPag = h('input', { type: 'text', class: 'leitor-inpag', inputmode: 'numeric', 'aria-label': 'Página' });
    const totPag = h('span', { class: 'leitor-tot' }, '/ –');
    const rotZoom = h('span', { class: 'leitor-zoom' }, '—');
    const inBusca = h('input', { type: 'search', class: 'leitor-busca', placeholder: 'Buscar neste PDF…', 'aria-label': 'Buscar no PDF' });
    const infoBusca = h('span', { class: 'leitor-infobusca' });
    const btnLado = opts.onAlternarLado ? h('button', { class: 'btn mini', type: 'button', onclick: () => opts.onAlternarLado() }, '◧ Ao lado da questão') : null;
    const titulo = h('div', { class: 'leitor-titulo' }, 'Selecione um documento');
    const btnTexto = h('button', { class: 'btn mini', type: 'button', 'aria-pressed': String(modoTexto), title: 'Mostrar o conteúdo dos slides como texto (bom para leitores de tela)', onclick: () => alternarTexto() }, modoTexto ? '🖼 Ver slides' : '📄 Ver como texto');
    const resultados = h('div', { class: 'leitor-resultados oculto' });
    const paginas = h('div', { class: 'leitor-paginas', tabindex: '0', role: 'region', 'aria-label': 'Conteúdo do PDF' },
      h('div', { class: 'leitor-vazio' }, 'Escolha uma aula na lista para abrir o PDF.'));

    const barra = h('div', { class: 'leitor-barra' },
      selDoc, titulo,
      h('div', { class: 'leitor-grupo' },
        h('button', { class: 'btn mini', type: 'button', title: 'Página anterior', onclick: () => irPara(paginaAtual() - 1) }, '‹'),
        inPag, totPag,
        h('button', { class: 'btn mini', type: 'button', title: 'Próxima página', onclick: () => irPara(paginaAtual() + 1) }, '›')),
      h('div', { class: 'leitor-grupo' },
        h('button', { class: 'btn mini', type: 'button', title: 'Diminuir zoom', onclick: () => zoom(1 / 1.2) }, '−'),
        rotZoom,
        h('button', { class: 'btn mini', type: 'button', title: 'Aumentar zoom', onclick: () => zoom(1.2) }, '+'),
        h('button', { class: 'btn mini', type: 'button', title: 'Ajustar à largura', onclick: () => definirEscala('largura') }, '↔')),
      h('div', { class: 'leitor-grupo leitor-grupo-busca' },
        inBusca, infoBusca,
        h('button', { class: 'btn mini', type: 'button', title: 'Resultado anterior', onclick: () => proximoResultado(-1) }, '▲'),
        h('button', { class: 'btn mini', type: 'button', title: 'Próximo resultado', onclick: () => proximoResultado(1) }, '▼')),
      btnTexto, btnLado);

    const el = h('div', { class: 'leitor' },
      h('aside', { class: 'leitor-docs' }, h('h4', null, 'Material de consulta'),
        h('p', { class: 'peq muted' }, 'PDFs das aulas. Leia aqui mesmo, sem sair da prova.'), listaDocs),
      h('section', { class: 'leitor-main' }, barra, resultados, paginas));

    function desenharLista() {
      P.set(listaDocs, docs.map((d, i) => {
        const e = estado[i];
        return h('button', { class: 'leitor-doc' + (i === atual ? ' ativo' : ''), type: 'button', onclick: () => abrir(i) },
          h('span', { class: 'leitor-doc-ico', 'aria-hidden': 'true' }, 'PDF'),
          h('span', null, h('b', null, d.titulo), h('small', null, e.pdf ? e.pdf.numPages + ' páginas' : e.carregando ? 'carregando…' : 'clique para abrir')));
      }));
      selDoc.value = atual === null ? '0' : String(atual);
    }

    // ---------- carregamento ----------
    function carregar(i) {
      const e = estado[i];
      if (e.pdf) return Promise.resolve(e.pdf);
      if (e.carregando) return e.carregando;
      const fonte = e.d.obter ? e.d.obter() : Promise.resolve(e.d.arquivo);
      e.carregando = fonte.then(src => {
        const base = { disableRange: true, disableStream: true, isEvalSupported: false, standardFontDataUrl: 'vendor/pdfjs/standard_fonts/' };
        const tarefa = lib.getDocument(Object.assign(base, typeof src === 'string' ? { url: src } : { data: src }));
        tarefa.onProgress = p => {
          if (atual === i && p.total) P.set(paginas, h('div', { class: 'leitor-vazio' }, 'Carregando… ' + Math.round(100 * p.loaded / p.total) + '%'));
        };
        return tarefa.promise;
      }).then(async pdf => {
        e.pdf = pdf;
        for (let n = 1; n <= pdf.numPages; n++) {
          const pg = await pdf.getPage(n);
          const vp = pg.getViewport({ scale: 1 });
          e.tamanhos.push({ w: vp.width, h: vp.height });
        }
        desenharLista();
        return pdf;
      }).catch(err => { e.carregando = null; throw err; });
      desenharLista();
      return e.carregando;
    }

    async function abrir(i) {
      if (atual !== null && atual !== i) guardarPosicao();
      atual = i;
      cancelarRenders();
      desenharLista();
      titulo.textContent = docs[i].titulo;
      P.set(paginas, h('div', { class: 'leitor-vazio' }, docs[i].obter && !estado[i].pdf ? 'Baixando o PDF do servidor…' : 'Carregando…'));
      try { await carregar(i); }
      catch (err) {
        if (atual === i) P.set(paginas, h('div', { class: 'leitor-vazio' }, 'Não foi possível carregar o PDF. Verifique a conexão e clique de novo na aula.'));
        return;
      }
      if (atual !== i) return;
      busca = { termo: '', paginas: [], pos: -1 };
      inBusca.value = ''; infoBusca.textContent = ''; resultados.classList.add('oculto');
      montarPaginas();
      const e = estado[i];
      restaurarPosicao(e.pagina, e.offset);
    }

    // ---------- layout e renderização ----------
    let io = null;
    function larguraUtil() { return Math.max(200, Math.min(1150, paginas.clientWidth - 28)); }
    function calcularEscala() {
      const e = estado[atual];
      if (e.escala === 'largura') {
        const maxW = Math.max.apply(null, e.tamanhos.map(t => t.w));
        escalaEfetiva = Math.min(4, larguraUtil() / maxW);
      } else escalaEfetiva = e.escala;
      rotZoom.textContent = Math.round(escalaEfetiva * 100) + '%';
    }
    function textoDaPagina(t) {
      return t.itens.map(it => it.str + (it.hasEOL ? '\n' : '')).join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    }
    function marcar(texto, termo) {
      if (!termo) return [document.createTextNode(texto)];
      const norm = Array.from(texto).map(c => c.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().charAt(0) || c);
      const alvo = termo.split('');
      const out = [];
      let ult = 0;
      for (let i = 0; i + alvo.length <= norm.length; i++) {
        let ok = true;
        for (let j = 0; j < alvo.length; j++) { const c = norm[i + j] === '\n' ? ' ' : norm[i + j]; if (c !== alvo[j]) { ok = false; break; } }
        if (ok) { out.push(document.createTextNode(texto.slice(ult, i)), h('mark', null, texto.slice(i, i + alvo.length))); ult = i + alvo.length; i += alvo.length - 1; }
      }
      out.push(document.createTextNode(texto.slice(ult)));
      return out;
    }
    async function montarTexto() {
      const e = estado[atual];
      if (!e || !e.pdf) return;
      if (!e.textos) P.set(paginas, h('div', { class: 'leitor-vazio' }, 'Extraindo o texto…'));
      const tx = await textosDe(e);
      if (estado[atual] !== e || !modoTexto) return;
      cancelarRenders();
      if (io) io.disconnect();
      P.set(paginas, h('div', { class: 'leitor-texto' }, tx.map((t, k) => h('section', { class: 'leitor-txt', 'data-p': String(k + 1), 'aria-labelledby': 'lt-' + k },
        h('h3', { id: 'lt-' + k }, 'Página ' + (k + 1) + ' de ' + tx.length), h('p', null, marcar(textoDaPagina(t), busca.termo))))));
      totPag.textContent = '/ ' + e.pdf.numPages;
      rotZoom.textContent = 'texto';
      atualizarIndicador();
    }
    function alternarTexto(v) {
      const e = estado[atual];
      if (e && e.pdf) guardarPosicao();
      modoTexto = v === undefined ? !modoTexto : !!v;
      btnTexto.setAttribute('aria-pressed', String(modoTexto));
      btnTexto.textContent = modoTexto ? '🖼 Ver slides' : '📄 Ver como texto';
      if (e && e.pdf) { montarPaginas(); restaurarPosicao(e.pagina, e.offset); }
    }
    function montarPaginas() {
      const e = estado[atual];
      if (modoTexto) { montarTexto(); return; }
      if (!e || !e.pdf || paginas.clientWidth === 0) return;
      calcularEscala();
      cancelarRenders();
      if (io) io.disconnect();
      io = new IntersectionObserver(observar, { root: paginas, rootMargin: '900px 0px' });
      const els = e.tamanhos.map((t, k) => {
        const w = Math.floor(t.w * escalaEfetiva), hh = Math.floor(t.h * escalaEfetiva);
        const pag = h('div', { class: 'leitor-pag', 'data-p': String(k + 1), style: { width: w + 'px', height: hh + 'px' } },
          h('canvas', { width: '0', height: '0' }), h('div', { class: 'leitor-marcas' }), h('span', { class: 'leitor-num' }, String(k + 1)));
        io.observe(pag);
        return pag;
      });
      P.set(paginas, els);
      totPag.textContent = '/ ' + e.pdf.numPages;
      atualizarIndicador();
    }
    function observar(entradas) {
      entradas.forEach(en => {
        const pag = en.target;
        if (en.isIntersecting) renderizar(pag);
        else liberar(pag);
      });
    }
    async function renderizar(pagEl) {
      const n = Number(pagEl.dataset.p);
      if (pagEl.dataset.ok === String(escalaEfetiva) || renderizando.has(pagEl)) return;
      const e = estado[atual];
      const docAtual = atual;
      try {
        const pg = await e.pdf.getPage(n);
        if (docAtual !== atual || !pagEl.isConnected) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const vp = pg.getViewport({ scale: escalaEfetiva });
        const canvas = pagEl.querySelector('canvas');
        canvas.width = Math.floor(vp.width * dpr);
        canvas.height = Math.floor(vp.height * dpr);
        canvas.style.width = Math.floor(vp.width) + 'px';
        canvas.style.height = Math.floor(vp.height) + 'px';
        const ctx = canvas.getContext('2d');
        const tarefa = pg.render({ canvasContext: ctx, viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null });
        renderizando.set(pagEl, tarefa);
        await tarefa.promise;
        pagEl.dataset.ok = String(escalaEfetiva);
        desenharMarcas(pagEl, pg, vp);
      } catch (err) {
        if (err && err.name !== 'RenderingCancelledException') console.warn('Falha ao desenhar página', n, err);
      } finally { renderizando.delete(pagEl); }
    }
    function liberar(pagEl) {
      const t = renderizando.get(pagEl);
      if (t) t.cancel();
      const c = pagEl.querySelector('canvas');
      if (c && c.width) { c.width = 0; c.height = 0; }
      delete pagEl.dataset.ok;
    }
    function cancelarRenders() { renderizando.forEach(t => { try { t.cancel(); } catch (e) { } }); renderizando.clear(); }

    // ---------- navegação ----------
    function paginaAtual() {
      const els = paginas.querySelectorAll('[data-p]');
      const ref = paginas.scrollTop + paginas.clientHeight * 0.3;
      let p = 1;
      els.forEach(pg => { if (pg.offsetTop <= ref) p = Number(pg.dataset.p); });
      return p;
    }
    function atualizarIndicador() {
      if (document.activeElement !== inPag) inPag.value = String(paginaAtual());
    }
    function irPara(n, offset) {
      const e = estado[atual];
      if (!e || !e.pdf) return;
      n = Math.max(1, Math.min(e.pdf.numPages, Number(n) || 1));
      const alvo = paginas.querySelector('[data-p="' + n + '"]');
      if (alvo) paginas.scrollTop = alvo.offsetTop - 10 + (offset || 0) * alvo.offsetHeight;
      if (alvo && modoTexto && !offset) { const h3 = alvo.querySelector('h3'); if (h3) { h3.setAttribute('tabindex', '-1'); h3.focus({ preventScroll: true }); } }
      atualizarIndicador();
    }
    function guardarPosicao() {
      const e = estado[atual];
      if (!e || !e.pdf) return;
      const p = paginaAtual();
      const alvo = paginas.querySelector('[data-p="' + p + '"]');
      e.pagina = p;
      e.offset = alvo ? (paginas.scrollTop + 10 - alvo.offsetTop) / alvo.offsetHeight : 0;
    }
    function restaurarPosicao(p, off) { requestAnimationFrame(() => irPara(p, off)); }
    paginas.addEventListener('scroll', () => { atualizarIndicador(); });
    inPag.addEventListener('keydown', ev => { if (ev.key === 'Enter') { irPara(inPag.value); paginas.focus(); } });
    inPag.addEventListener('blur', atualizarIndicador);

    function definirEscala(v) {
      const e = estado[atual];
      if (!e || !e.pdf) return;
      guardarPosicao();
      e.escala = v;
      montarPaginas();
      restaurarPosicao(e.pagina, e.offset);
    }
    function zoom(f) {
      if (atual === null) return;
      definirEscala(Math.max(0.3, Math.min(4, escalaEfetiva * f)));
    }

    // relayout quando o tamanho muda (troca de aba, painel lateral, janela)
    let tRel = null;
    const ro = new ResizeObserver(() => {
      clearTimeout(tRel);
      tRel = setTimeout(() => {
        const e = estado[atual];
        if (!e || !e.pdf || paginas.clientWidth === 0) return;
        if (modoTexto) { if (!paginas.querySelector('[data-p]')) { montarPaginas(); restaurarPosicao(e.pagina, e.offset); } return; }
        const antes = escalaEfetiva;
        const temPaginas = !!paginas.querySelector('.leitor-pag');
        if (e.escala === 'largura' || !temPaginas) {
          if (!travaPosicao) guardarPosicao();
          travaPosicao = false;
          calcularEscala();
          if (Math.abs(antes - escalaEfetiva) > 0.005 || !temPaginas) { montarPaginas(); restaurarPosicao(e.pagina, e.offset); }
        }
      }, 120);
    });
    ro.observe(paginas);

    // ---------- busca ----------
    async function textosDe(e) {
      if (e.textos) return e.textos;
      const arr = [];
      for (let n = 1; n <= e.pdf.numPages; n++) {
        const pg = await e.pdf.getPage(n);
        const tc = await pg.getTextContent();
        const itens = tc.items.filter(it => it.str !== undefined);
        arr.push({ itens, texto: nb(itens.map(it => it.str).join(' ')) });
      }
      e.textos = arr;
      return arr;
    }
    async function buscar(termo) {
      const e = estado[atual];
      termo = nb(termo);
      busca = { termo, paginas: [], pos: -1 };
      paginas.querySelectorAll('.leitor-marcas').forEach(m => P.set(m));
      if (!e || !e.pdf || termo.length < 2) { infoBusca.textContent = ''; resultados.classList.add('oculto'); return; }
      infoBusca.textContent = 'buscando…';
      const tx = await textosDe(e);
      if (nb(inBusca.value) !== termo) return;
      tx.forEach((t, k) => { if (t.texto.includes(termo)) busca.paginas.push(k + 1); });
      infoBusca.textContent = busca.paginas.length ? busca.paginas.length + ' pág.' : 'nada encontrado';
      P.set(resultados, busca.paginas.slice(0, 60).map(n => {
        const t = tx[n - 1].texto, i = t.indexOf(termo);
        const trecho = (i > 30 ? '…' : '') + t.slice(Math.max(0, i - 30), i) ;
        return h('button', { type: 'button', class: 'leitor-res', onclick: () => { busca.pos = busca.paginas.indexOf(n); irPara(n); } },
          h('b', null, 'p. ' + n), ' ', trecho, h('mark', null, t.substr(i, termo.length)), t.slice(i + termo.length, i + termo.length + 40) + '…');
      }));
      resultados.classList.toggle('oculto', !busca.paginas.length);
      // redesenha as marcas nas páginas já visíveis
      paginas.querySelectorAll('.leitor-pag[data-ok]').forEach(async pagEl => {
        const pg = await e.pdf.getPage(Number(pagEl.dataset.p));
        desenharMarcas(pagEl, pg, pg.getViewport({ scale: escalaEfetiva }));
      });
      if (modoTexto) await montarTexto();
      if (busca.paginas.length) { busca.pos = 0; irPara(busca.paginas[0]); }
    }
    function desenharMarcas(pagEl, pg, vp) {
      const camada = pagEl.querySelector('.leitor-marcas');
      P.set(camada);
      const e = estado[atual];
      if (!busca.termo || !e.textos) return;
      const n = Number(pagEl.dataset.p);
      if (!busca.paginas.includes(n)) return;
      const termo = busca.termo, primeira = termo.split(' ')[0];
      let itens = e.textos[n - 1].itens.filter(it => nb(it.str).includes(termo));
      if (!itens.length) itens = e.textos[n - 1].itens.filter(it => primeira.length > 2 && nb(it.str).includes(primeira));
      itens.forEach(it => {
        const t = lib.Util.transform(vp.transform, it.transform);
        const alt = Math.hypot(t[2], t[3]);
        const larg = it.width * vp.scale;
        camada.append(h('div', { class: 'leitor-marca', style: { left: t[4] + 'px', top: (t[5] - alt) + 'px', width: larg + 'px', height: (alt * 1.2) + 'px' } }));
      });
    }
    function proximoResultado(d) {
      if (!busca.paginas.length) return;
      busca.pos = (busca.pos + d + busca.paginas.length) % busca.paginas.length;
      irPara(busca.paginas[busca.pos]);
    }
    let tBusca = null;
    inBusca.addEventListener('input', () => { clearTimeout(tBusca); tBusca = setTimeout(() => buscar(inBusca.value), 350); });
    inBusca.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); if (nb(inBusca.value) === busca.termo) proximoResultado(ev.shiftKey ? -1 : 1); else buscar(inBusca.value); } });

    desenharLista();

    return {
      el,
      abrir,
      setModoTexto(v) { alternarTexto(!!v); },
      /** Chame antes de mover o leitor para outro lugar da página. */
      prepararMudanca() { if (atual !== null && !travaPosicao) { guardarPosicao(); travaPosicao = true; } },
      setCompacto(v) {
        compacto = !!v;
        el.classList.toggle('compacto', compacto);
        estado.forEach(e => { e.escala = 'largura'; });
        if (btnLado) btnLado.textContent = compacto ? '✕ Fechar painel' : '◧ Ao lado da questão';
        if (atual === null && compacto) abrir(0);
      },
      /** Baixa os PDFs em segundo plano (cache do navegador), espalhando a carga entre os alunos. */
      prefetch(atrasoMax) {
        docs.forEach((d, i) => setTimeout(() => {
          if (d.obter) carregar(i).catch(() => { });
          else fetch(d.arquivo, { cache: 'force-cache' }).catch(() => { });
        }, 15000 + Math.random() * (atrasoMax || 90000) + i * 3000));
      }
    };
  };
})();
