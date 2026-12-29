/* Página da prova: landing, prova em tela cheia, monitoramento, salvamento, envio e arquivo do aluno. */
(function () {
  'use strict';
  const { h, $, $$ } = P;
  const W = P.widgets;
  const LS = 'provaBD3av3:';

  const S = {
    offset: 0, cfg: null, token: null, nome: '', matricula: '', questoes: [], material: [], respostas: {},
    pendentes: [], atual: 0, fimMs: 0, sujo: false, sincronizando: false, ultimaSync: 0, ultimaTentativa: 0,
    finalizando: false, finalizado: false, codigo: null, envio: null, avisos: {}, syncPreFinal: false, emProva: false
  };
  const mon = { ativo: false, fsSaidaEm: null, ocultaEm: null, focoEm: null };
  const SUSPEITOS = ['saida_tela_cheia', 'aba_oculta', 'perda_foco', 'sem_tela_cheia', 'retomada_outro_dispositivo', 'camera_desligada'];
  const RETORNO = { retorno_tela_cheia: 'saida_tela_cheia', aba_visivel: 'aba_oculta', retorno_foco: 'perda_foco', camera_religada: 'camera_desligada' };
  const NOME_OCORR = {
    saida_tela_cheia: 'Saída da tela cheia', aba_oculta: 'Troca de aba ou janela minimizada', perda_foco: 'Janela da prova perdeu o foco',
    sem_tela_cheia: 'Navegador sem suporte a tela cheia', retomada_outro_dispositivo: 'Prova aberta em outro dispositivo/navegador',
    camera_desligada: 'Câmera desligada'
  };
  S.ocorrencias = [];
  const agoraServ = () => Date.now() + S.offset;

  // ============================================================
  //  Armazenamento local (resiliência a queda de rede/navegador)
  // ============================================================
  function lerLocal(mat) { try { return JSON.parse(localStorage.getItem(LS + mat) || 'null'); } catch (e) { return null; } }
  let tLocal = null;
  function salvarLocal(imediato) {
    const f = () => {
      try {
        localStorage.setItem(LS + S.matricula, JSON.stringify({
          token: S.token, nome: S.nome, integrantes: S.integrantes, respostas: S.respostas, ocorrencias: S.ocorrencias, a11y: S.a11y, pendentes: S.pendentes, atual: S.atual,
          finalizado: S.finalizado, codigo: S.codigo, envio: S.envio, questoes: S.finalizado ? S.questoes : undefined, nomeTipo: S.nomeTipo,
          cfg: S.finalizado ? S.cfg : undefined, salvoEm: Date.now()
        }));
      } catch (e) { }
    };
    clearTimeout(tLocal);
    if (imediato) f(); else tLocal = setTimeout(f, 300);
  }

  // ============================================================
  //  LANDING
  // ============================================================
  function estadoLocal() {
    if (!S.cfg || !S.cfg.inicio || !S.cfg.fim) return 'nao_configurada';
    const t = agoraServ();
    if (t < S.cfg.inicio) return 'antes';
    if (t >= S.cfg.fim) return 'encerrada';
    return 'aberta';
  }

  async function carregarStatus() {
    try {
      const r = await P.api('status', {}, { tentativas: 1 });
      S.offset = r.agora - Date.now();
      S.cfg = r.config;
      P.set($('#l-erro'));
      atualizarLanding();
    } catch (e) {
      P.set($('#l-erro'), h('div', { class: 'alerta erro' }, e.message));
      $('#l-estado').className = 'pilula vermelho';
      P.set($('#l-estado'), h('span', { class: 'ponto' }), ' Sem conexão');
    }
  }

  let estadoAnterior = null;
  function atualizarLanding() {
    if (S.emProva || !S.cfg) return;
    const c = S.cfg;
    $('#l-sobre').textContent = c.disciplina + ' · Turma ' + c.turma;
    $('#l-titulo').textContent = c.titulo;
    $('#l-prof').textContent = c.professor;
    document.title = 'Prova · ' + c.disciplina + ' · ' + c.turma;
    if (c.instrucoes && !$('#l-extra').childNodes.length) $('#l-extra').append(h('div', { class: 'alerta info' }, c.instrucoes));
    renderColegas();
    $('#l-codigo').classList.toggle('oculto', !c.exigeCodigo);
    $('#l-camera').classList.toggle('oculto', !c.exigeCamera);
    $('#l-inst-cam').classList.toggle('oculto', !c.exigeCamera);
    $('#l-exec').classList.toggle('oculto', c.executarCodigo === false);
    const boxTipo = $('#l-tipo');
    boxTipo.classList.toggle('oculto', !c.tiposEscolha);
    if (c.tiposEscolha && $('#l-tipos').childElementCount !== c.tiposEscolha.length) {
      P.set($('#l-tipos'), c.tiposEscolha.map(t => {
        const partes = String(t.nome).split('·');
        return h('label', { class: 'tipo-op' }, h('input', { type: 'radio', name: 'tipo-prova', value: t.id }),
          h('span', null, h('b', null, partes[0].trim()), partes[1] ? h('small', null, partes[1].trim()) : null));
      }));
    }
    const est = estadoLocal();
    const pil = $('#l-estado'), jan = $('#l-janela'), btn = $('#btn-iniciar');
    const rotulos = { nao_configurada: ['Horário não definido', ''], antes: ['Aguardando início', 'ambar'], aberta: ['Prova aberta', 'verde'], encerrada: ['Prova encerrada', 'vermelho'] };
    pil.className = 'pilula ' + rotulos[est][1];
    P.set(pil, h('span', { class: 'ponto' }), ' ' + rotulos[est][0]);
    const linhaHorario = c.inicio ? h('span', null, 'Início: ', h('b', null, P.fmtDataHora(c.inicio)), ' · Término máximo: ', h('b', null, P.fmtDataHora(c.fim))) : null;
    if (est === 'nao_configurada') P.set(jan, h('span', null, 'O professor ainda não definiu o horário da prova.'));
    else if (est === 'antes') P.set(jan, linhaHorario, h('span', { class: 'muted' }, 'A prova abre em'), h('span', { class: 'contagem' }, P.fmtDurLonga(c.inicio - agoraServ())));
    else if (est === 'aberta') P.set(jan, linhaHorario, h('span', { class: 'muted' }, 'Tempo restante até o término'), h('span', { class: 'contagem' }, P.fmtDur(c.fim - agoraServ())));
    else P.set(jan, linhaHorario, h('span', null, 'O prazo desta prova terminou. Não é mais possível iniciá-la.'));
    btn.disabled = est !== 'aberta' || S.entrando;
    if (estadoAnterior && estadoAnterior !== est) carregarStatus();
    estadoAnterior = est;
  }

  function prepararLanding() {
    try {
      const u = JSON.parse(localStorage.getItem(LS + 'ultimo') || 'null');
      if (u) { $('#in-nome').value = u.nome || ''; $('#in-mat').value = u.matricula || ''; $('#in-a11y').checked = !!u.a11y; document.body.classList.toggle('a11y', !!u.a11y); mostrarJaEnviada(); }
    } catch (e) { }
    $('#in-mat').addEventListener('input', mostrarJaEnviada);
    $('#in-a11y').addEventListener('change', () => document.body.classList.toggle('a11y', $('#in-a11y').checked));
    $('#f-inicio').addEventListener('submit', entrar);
    $('#btn-camera').addEventListener('click', ativarCameraEntrada);
    $('#sel-cam').addEventListener('change', trocarDispositivo);
    $('#sel-mic').addEventListener('change', trocarDispositivo);
    $('#btn-cam-religar').addEventListener('click', religarCamera);
    $('#btn-cam-celular').addEventListener('click', () => parearCelular($('#cam-par-entrada'), false, () => mostrarCamEntrada(true, null, 'celular')));
    $('#btn-cam-off-celular').addEventListener('click', parearCelularNaProva);
    $('#btn-add-colega').addEventListener('click', () => {
      S.colegasForm.push({ nome: '', matricula: '' });
      renderColegas();
      const ins = P.$$('#l-colegas .colega input');
      if (ins.length >= 2) ins[ins.length - 2].focus();
    });
    carregarStatus();
    setInterval(atualizarLanding, 1000);
    setInterval(() => { if (!S.emProva) carregarStatus(); }, 30000);
  }

  function mostrarJaEnviada() {
    const mat = normMat($('#in-mat').value);
    const loc = mat ? lerLocal(mat) : null;
    const box = $('#l-ja-enviada');
    if (loc && loc.finalizado && loc.codigo) {
      P.set(box, h('div', { class: 'alerta ok' },
        h('div', null, 'Esta matrícula já enviou a prova neste navegador. Código de consulta: ', h('b', { class: 'mono' }, loc.codigo)),
        loc.questoes ? h('button', { class: 'btn mini', style: { marginTop: '8px' }, onclick: () => baixarArquivo(loc) }, 'Baixar meu arquivo de prova') : null));
    } else P.set(box);
  }

  const normMat = m => String(m || '').trim().toUpperCase().replace(/\s+/g, '');

  // ---------- colegas (prova em grupo): o número de pessoas define se é individual ou em grupo ----------
  S.colegasForm = [];
  function renderColegas() {
    const c = S.cfg || {};
    const max = c.maxIntegrantes || 3;
    const podeGrupo = c.permitirGrupo !== false;
    if (!podeGrupo) S.colegasForm = [];
    P.set($('#l-colegas'), S.colegasForm.map((col, i) => {
      const n = h('input', { type: 'text', placeholder: 'Nome do colega ' + (i + 1), value: col.nome, maxlength: '120', 'aria-label': 'Nome completo do colega ' + (i + 1) });
      const m = h('input', { type: 'text', placeholder: 'Matrícula', value: col.matricula, maxlength: '20', 'aria-label': 'Matrícula do colega ' + (i + 1) });
      n.addEventListener('input', () => { col.nome = n.value; });
      m.addEventListener('input', () => { col.matricula = m.value; });
      return h('div', { class: 'colega' }, n, m, h('button', { class: 'x', type: 'button', title: 'Remover colega ' + (i + 1), 'aria-label': 'Remover colega ' + (i + 1), onclick: () => { S.colegasForm.splice(i, 1); renderColegas(); $('#btn-add-colega').focus(); } }, '×'));
    }));
    $('#btn-add-colega').classList.toggle('oculto', !podeGrupo || S.colegasForm.length >= max - 1);
    const total = S.colegasForm.length + 1;
    $('#l-modo').textContent = !podeGrupo ? 'Esta prova é individual.'
      : total === 1 ? 'Prova individual. Para fazer em grupo, adicione colegas (até ' + max + ' pessoas, contando você).'
        : 'Prova em grupo: ' + total + ' pessoas.' + (total < max ? ' Colegas atrasados podem ser incluídos depois, pelo botão “Grupo” no topo da prova.' : '');
  }
  function colegasValidos() {
    const lista = S.colegasForm.map(c => ({ nome: c.nome.replace(/\s+/g, ' ').trim(), matricula: normMat(c.matricula) })).filter(c => c.nome || c.matricula);
    lista.forEach(c => {
      if (c.nome.length < 5 || c.nome.indexOf(' ') < 0) throw new Error('Informe o nome completo de cada colega.');
      if (!/^[A-Z0-9.\-\/_]{3,20}$/.test(c.matricula)) throw new Error('Matrícula inválida para ' + c.nome + '.');
    });
    return lista;
  }

  async function entrar(ev) {
    ev.preventDefault();
    if (S.entrando || S.emProva) return;   // segundo clique enquanto a prova abre
    const erro = $('#l-erro');
    P.set(erro);
    const nome = $('#in-nome').value.replace(/\s+/g, ' ').trim();
    const mat = normMat($('#in-mat').value);
    if (nome.length < 5 || nome.indexOf(' ') < 0) return erro.append(h('div', { class: 'alerta erro' }, 'Informe seu nome completo.'));
    if (!/^[A-Z0-9.\-\/_]{3,20}$/.test(mat)) return erro.append(h('div', { class: 'alerta erro' }, 'Informe uma matrícula válida (somente letras, números, ponto ou hífen).'));
    if (!$('#in-ok').checked) return erro.append(h('div', { class: 'alerta erro' }, 'Marque a caixa confirmando que leu as instruções.'));
    let integrantes;
    try { integrantes = colegasValidos(); } catch (e2) { return erro.append(h('div', { class: 'alerta erro', role: 'alert' }, e2.message)); }
    const tipoSel = document.querySelector('input[name="tipo-prova"]:checked');
    if (S.cfg && S.cfg.tiposEscolha && !tipoSel) return erro.append(h('div', { class: 'alerta erro', role: 'alert' }, 'Escolha o tipo de prova.'));
    const codigoAcesso = $('#in-codigo').value.trim();
    if (S.cfg && S.cfg.exigeCodigo && !codigoAcesso) return erro.append(h('div', { class: 'alerta erro', role: 'alert' }, 'Informe o código de acesso dado pelo professor.'));
    if (estadoLocal() !== 'aberta') return erro.append(h('div', { class: 'alerta erro' }, 'A prova não está aberta agora.'));

    // a tela cheia precisa ser pedida dentro do clique
    const fs = entrarTelaCheia();
    S.entrando = true;
    const btn = $('#btn-iniciar');
    btn.disabled = true; btn.textContent = 'Entrando…';
    mostrarSplash(true);
    try {
      const local = lerLocal(mat);
      const r = await P.api('iniciar', { nome, matricula: mat, camera: camAtiva() ? CAM.modo : undefined, camInfo: camAtiva() ? camInfo() : undefined, parId: CAM.modo === 'celular' ? CAM.parId : undefined, integrantes, tipo: tipoSel ? tipoSel.value : undefined, codigoAcesso, acessivel: $('#in-a11y').checked || undefined, token: local && !local.finalizado ? local.token : undefined, ua: navigator.userAgent }, { tentativas: 2 });
      await fs.catch(() => { });
      localStorage.setItem(LS + 'ultimo', JSON.stringify({ nome, matricula: mat, a11y: $('#in-a11y').checked }));
      iniciarProva(r, local);
      setTimeout(() => mostrarSplash(false), 350);
    } catch (e) {
      mostrarSplash(false);
      sairTelaCheia();
      erro.append(h('div', { class: 'alerta erro', role: 'alert' }, e.message));
    } finally {
      S.entrando = false;
      btn.textContent = 'Iniciar prova em tela cheia';
    }
  }

  /** Tela de espera entre o clique em "Iniciar" e a prova aberta: impede um segundo clique. */
  function mostrarSplash(sim) {
    const el = $('#splash');
    el.classList.toggle('oculto', !sim);
    if (sim) P.anunciar('Preparando sua prova. Aguarde.');
  }

  // ============================================================
  //  Tela cheia
  // ============================================================
  const fsElemento = () => document.fullscreenElement || document.webkitFullscreenElement || null;
  const fsSuportado = () => !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);
  function entrarTelaCheia() {
    const el = document.documentElement;
    try {
      if (el.requestFullscreen) return el.requestFullscreen({ navigationUI: 'hide' });
      if (el.webkitRequestFullscreen) { el.webkitRequestFullscreen(); return Promise.resolve(); }
    } catch (e) { return Promise.reject(e); }
    return Promise.reject(new Error('Tela cheia não suportada'));
  }
  function sairTelaCheia() {
    try {
      if (!fsElemento()) return;
      if (document.exitFullscreen) document.exitFullscreen().catch(() => { });
      else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
    } catch (e) { }
  }

  // ============================================================
  //  PROVA
  // ============================================================
  function iniciarProva(r, local) {
    S.offset = r.agora - Date.now();
    S.token = r.token; S.nome = r.nome; S.matricula = r.matricula; S.cfg = r.config;
    S.fimMs = r.fim || r.config.fim; S.questoes = r.questoes; S.material = r.material || [];
    S.tipo = r.tipo; S.nomeTipo = r.nomeTipo || ('Tipo ' + r.tipo); S.tempoExtra = r.tempoExtra || 0;
    S.a11y = !!(r.acessivel || $('#in-a11y').checked);
    document.body.classList.toggle('a11y', S.a11y);
    S.snippets = r.snippets || []; S.pdfs = r.pdfs || []; S.integrantes = r.integrantes || [];
    S.banco = r.banco || null;
    S.camExigida = !!(r.camera && r.camera.exigida && !r.camera.dispensada);
    const mesmoNavegador = local && local.token === r.token && !local.finalizado;
    S.respostas = mesmoNavegador && local.respostas ? local.respostas : (r.respostas || {});
    S.pendentes = mesmoNavegador && Array.isArray(local.pendentes) ? local.pendentes : [];
    S.ocorrencias = mesmoNavegador && Array.isArray(local.ocorrencias) ? local.ocorrencias : [];
    mesclarOcorrencias(r.ocorrencias || []);
    S.atual = mesmoNavegador && local.atual < S.questoes.length ? local.atual : 0;
    S.sujo = !!mesmoNavegador;
    S.ultimaSync = Date.now();
    S.emProva = true;
    salvarLocal(true);

    $('#tela-inicio').classList.add('oculto');
    $('#tela-prova').classList.remove('oculto');
    const topo = $('.topo');
    const medirTopo = () => document.documentElement.style.setProperty('--topo-h', topo.offsetHeight + 'px');
    new ResizeObserver(medirTopo).observe(topo);
    medirTopo();
    $('#t-nome').textContent = S.nome;
    $('#t-sub').textContent = 'Matrícula ' + S.matricula + ' · ' + S.cfg.disciplina + ' · ' + S.cfg.turma;
    $$('.aba').forEach(b => b.addEventListener('click', () => trocarAba(b.dataset.v)));
    $('#btn-finalizar').addEventListener('click', confirmarFinalizar);
    $('#t-salv').addEventListener('click', () => { if (Date.now() - S.ultimaTentativa > 8000) sincronizar(true); });
    $('#btn-grupo').addEventListener('click', modalGrupo);
    $('#btn-ocorr').addEventListener('click', modalOcorrencias);
    atualizarOcorrencias();
    atualizarBotaoGrupo();
    $('#btn-volta-fs').addEventListener('click', () => entrarTelaCheia().catch(() => P.toast('Não foi possível entrar em tela cheia. Tente a tecla F11.', 'erro')));

    renderLateral();
    irPara(S.atual);
    renderMaterial();
    ativarMonitoramento();
    iniciarCameraProva();
    iniciarChat(r);
    if (!fsSuportado()) registrar('sem_tela_cheia', 'navegador sem suporte a tela cheia');
    else if (!fsElemento()) { registrar('saida_tela_cheia', 'iniciou fora da tela cheia'); mon.fsSaidaEm = Date.now(); mostrarOverlayFS(); }
    if (r.retomada) P.toast('Prova retomada. Suas respostas foram recuperadas.', 'ok', 4500);
    if (S.tempoExtra) P.toast('Você tem ' + S.tempoExtra + ' minutos de tempo adicional. Término às ' + P.fmtHora(S.fimMs) + '.', 'ok', 7000);
    if (S.a11y) P.anunciar('Prova iniciada em modo acessível. ' + S.nomeTipo + '. ' + S.questoes.length + ' questões. Término às ' + P.fmtHora(S.fimMs) + '. Use o link “Ir para a questão” ou a lista de questões.');
    setInterval(tick, 500);
    setInterval(cicloSync, 4000);
    tick();
  }

  function trocarAba(v) {
    if (v === 'material' && S.ladoAberto) alternarLado(false);
    $$('.aba').forEach(b => b.classList.toggle('ativa', b.dataset.v === v));
    $('#v-prova').classList.toggle('oculto', v !== 'prova');
    $('#v-material').classList.toggle('oculto', v !== 'material');
    window.scrollTo(0, 0);
  }

  function renderLateral() {
    const lat = $('#lateral');
    P.set(lat);
    let bloco = null, grade = null;
    S.questoes.forEach((q, i) => {
      if (q.bloco !== bloco) {
        bloco = q.bloco;
        lat.append(h('h4', null, bloco));
        grade = h('div', { class: 'grade-q' });
        lat.append(grade);
      }
      grade.append(h('button', { class: 'qnum', 'data-i': i, title: q.titulo, 'aria-label': 'Questão ' + (i + 1) + ': ' + q.titulo, onclick: () => irPara(i) }, String(i + 1)));
    });
    lat.append(h('div', { class: 'legenda' },
      h('span', null, h('i', { style: { background: 'var(--azul-claro)', borderColor: '#b9cdee' } }), 'respondida'),
      h('span', null, h('i'), 'em branco')),
      h('div', { class: 'peq muted', style: { marginTop: '14px' } }, 'Valor total: ', h('b', null, P.fmtNota(S.questoes.reduce((s, q) => s + q.valor, 0))), ' pontos'));
    atualizarLateral();
  }
  function atualizarLateral() {
    $$('.qnum').forEach(b => {
      const i = Number(b.dataset.i);
      const resp = W.respondida(S.questoes[i], S.respostas[S.questoes[i].id]);
      b.classList.toggle('resp', resp);
      b.classList.toggle('atual', i === S.atual);
      b.setAttribute('aria-label', 'Questão ' + (i + 1) + ': ' + S.questoes[i].titulo + (resp ? ', respondida' : ', em branco'));
      if (i === S.atual) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
    });
  }

  function irPara(i) {
    S.atual = Math.max(0, Math.min(S.questoes.length - 1, i));
    const q = S.questoes[S.atual];
    const main = $('#principal');
    const widget = W.render(q, S.respostas[q.id], v => mudou(q.id, v), { acessivel: S.a11y, banco: S.banco, chaveTestes: 'bd3av3_testes_' + S.token + '_' });
    P.set(main, 
      h('article', { class: 'questao' },
        h('div', { class: 'q-cab' },
          h('span', { class: 'q-num' }, 'Questão ' + (S.atual + 1) + ' de ' + S.questoes.length + ' · ' + (P.rotuloTipo[q.tipo] || q.tipo) + ' · ' + S.nomeTipo.split('·')[0].trim()),
          h('span', { class: 'q-valor' }, P.fmtNota(q.valor) + (q.valor === 1 ? ' ponto' : ' pontos'))),
        h('h2', { class: 'q-titulo', tabindex: '-1', id: 'q-titulo' }, q.titulo),
        P.realcarBlocos(h('div', { class: 'enunciado', html: q.enunciado })),
        widget),
      h('div', { class: 'q-nav' },
        h('button', { class: 'btn', disabled: S.atual === 0, onclick: () => irPara(S.atual - 1) }, '← Anterior'),
        S.atual < S.questoes.length - 1
          ? h('button', { class: 'btn primario', onclick: () => irPara(S.atual + 1) }, 'Próxima →')
          : h('button', { class: 'btn sucesso', onclick: confirmarFinalizar }, 'Revisar e finalizar')));
    atualizarLateral();
    salvarLocal();
    window.scrollTo(0, 0);
    const tit = $('#q-titulo');
    if (tit && S.emProva && !document.querySelector('.modal-fundo')) tit.focus({ preventScroll: true });
  }

  function mudou(qid, v) {
    if (S.finalizando) return;
    if (v === undefined) delete S.respostas[qid]; else S.respostas[qid] = v;
    S.sujo = true;
    salvarLocal();
    atualizarLateral();
    setStatusSalv('pendente');
  }

  // ---------- grupo durante a prova ----------
  function atualizarBotaoGrupo() {
    const b = $('#btn-grupo');
    const n = S.integrantes.length;
    b.textContent = n ? '👥 Grupo (' + (n + 1) + ')' : '👥 Individual';
    b.classList.toggle('oculto', !S.cfg.permitirGrupo && !n);
    $('#t-sub').textContent = 'Matrícula ' + S.matricula + (n ? ' + ' + n + ' colega' + (n > 1 ? 's' : '') : '') + ' · ' + S.nomeTipo + ' · ' + S.cfg.turma;
  }
  async function alterarGrupo(op, integrante) {
    const r = await P.api('integrantes', { matricula: S.matricula, token: S.token, op, integrante }, { tentativas: 1 });
    S.integrantes = r.integrantes;
    salvarLocal(true);
    atualizarBotaoGrupo();
  }
  function modalGrupo() {
    const max = S.cfg.maxIntegrantes || 3;
    const corpo = h('div');
    const desenhar = (msg) => {
      const inNome = h('input', { type: 'text', placeholder: 'Nome completo do colega', maxlength: '120' });
      const inMat = h('input', { type: 'text', placeholder: 'Matrícula', maxlength: '20' });
      const podeAdd = S.cfg.permitirGrupo && S.integrantes.length + 1 < max;
      P.set(corpo,
        h('p', { class: 'peq muted' }, 'A prova do grupo é respondida neste computador. Cada integrante verá o resultado com a própria matrícula e o mesmo código de consulta.'),
        h('div', { class: 'integrante' }, h('div', null, h('b', null, S.nome), h('br'), h('small', null, S.matricula + ' · iniciou a prova'))),
        S.integrantes.map(it => h('div', { class: 'integrante' },
          h('div', null, h('b', null, it.nome), h('br'), h('small', null, it.matricula + (it.adicionadoEm ? ' · incluído às ' + P.fmtHora(Date.parse(it.adicionadoEm)) : ''))),
          h('button', { class: 'btn mini', type: 'button', onclick: async () => {
            if (!(await P.confirmar('Remover integrante', 'Remover ' + it.nome + ' do grupo? A remoção fica registrada.', 'Remover', 'perigo'))) return;
            try { await alterarGrupo('remover', { matricula: it.matricula }); P.toast('Integrante removido.', 'ok'); } catch (e) { P.toast(e.message, 'erro', 5000); }
            desenhar();
          } }, 'Remover'))),
        msg ? h('div', { class: 'alerta erro' }, msg) : null,
        podeAdd ? h('div', { style: { marginTop: '12px' } }, h('b', { class: 'peq' }, 'Incluir colega'),
          h('div', { class: 'colega', style: { gridTemplateColumns: '1fr 130px auto' } }, inNome, inMat,
            h('button', { class: 'btn primario mini', type: 'button', onclick: async (ev) => {
              const nome = inNome.value.replace(/\s+/g, ' ').trim(), mat = normMat(inMat.value);
              if (nome.length < 5 || nome.indexOf(' ') < 0) return desenhar('Informe o nome completo do colega.');
              if (!/^[A-Z0-9.\-\/_]{3,20}$/.test(mat)) return desenhar('Informe uma matrícula válida.');
              ev.target.disabled = true;
              try { await alterarGrupo('adicionar', { nome, matricula: mat }); P.toast(nome + ' incluído(a) no grupo.', 'ok'); desenhar(); }
              catch (e) { desenhar(e.message); }
            } }, 'Incluir'))) :
          h('p', { class: 'peq muted' }, S.cfg.permitirGrupo ? 'O grupo já tem o número máximo de integrantes (' + max + ').' : 'Esta prova é individual.'));
    };
    desenhar();
    P.modal({ titulo: 'Integrantes', corpo, botoes: [{ texto: 'Fechar', classe: 'primario', valor: true }] });
  }

  // ---------- material de consulta (leitor de PDF) ----------
  function renderMaterial() {
    const raiz = h('div', { class: 'mat-raiz' });
    const conteudo = h('div', { class: 'mat-conteudo' });
    const paineis = { conceitos: montarConceitos(), snippets: montarSnippets(), slides: null };
    const docs = []
      .concat((S.pdfs || []).map(m => ({ titulo: m.titulo, obter: () => baixarPdf(m.id) })))
      .concat(((window.PROVA_CONFIG || {}).MATERIAL_PDFS || []));
    if (docs.length && window.pdfjsLib) {
      S.leitor = P.LeitorPDF(docs, { modoTexto: S.a11y });
      paineis.slides = S.leitor.el;
      S.leitor.prefetch(120000);
    } else paineis.slides = h('div', { class: 'leitor-vazio', style: { padding: '60px' } }, 'Nenhum PDF foi disponibilizado pelo professor.');
    const botoes = {};
    const mostrar = k => {
      S.subaba = k;
      Object.keys(botoes).forEach(x => { botoes[x].classList.toggle('ativa', x === k); botoes[x].setAttribute('aria-pressed', String(x === k)); });
      if (S.leitor && k !== 'slides') S.leitor.prepararMudanca();
      P.set(conteudo, paineis[k]);
      conteudo.classList.toggle('sem-rolagem', k === 'slides');
      conteudo.scrollTop = 0;
    };
    [['conceitos', 'Conceitos'], ['snippets', 'Funções e snippets'], ['slides', 'Slides (PDF)' + (docs.length ? ' · ' + docs.length : '')]].forEach(([k, rot]) => {
      botoes[k] = h('button', { class: 'mat-subaba', type: 'button', 'aria-pressed': 'false', onclick: () => mostrar(k) }, rot);
    });
    S.btnLado = h('button', { class: 'btn mini', type: 'button', style: { marginLeft: 'auto' }, onclick: () => alternarLado() }, '◧ Ao lado da questão');
    raiz.append(h('div', { class: 'mat-subabas' }, botoes.conceitos, botoes.snippets, botoes.slides, S.btnLado), conteudo);
    S.matRaiz = raiz;
    P.set($('#material'), raiz);
    mostrar('conceitos');
  }

  async function baixarPdf(id) {
    const r = await P.api('material_pdf', { matricula: S.matricula, token: S.token, id }, { tentativas: 2, timeout: 120000 });
    const bin = atob(r.base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  /** Abre/fecha o material num painel ao lado da questão (o mesmo elemento muda de lugar). */
  function alternarLado(abrir) {
    if (!S.matRaiz) return;
    abrir = abrir === undefined ? !S.ladoAberto : abrir;
    S.ladoAberto = abrir;
    const painel = $('#painel-lado');
    if (S.leitor) S.leitor.prepararMudanca();
    if (abrir) {
      painel.append(S.matRaiz);
      painel.classList.remove('oculto');
      $('#v-prova').classList.add('com-lado');
      if ($('#v-prova').classList.contains('oculto')) trocarAba('prova');
    } else {
      $('#material').append(S.matRaiz);
      painel.classList.add('oculto');
      $('#v-prova').classList.remove('com-lado');
    }
    S.matRaiz.classList.toggle('compacto', abrir);
    if (S.leitor) S.leitor.setCompacto(abrir);
    S.btnLado.textContent = abrir ? '✕ Fechar painel' : '◧ Ao lado da questão';
  }

  function montarConceitos() {
    const busca = h('input', { type: 'text', placeholder: 'Buscar nos conceitos…', 'aria-label': 'Buscar nos conceitos' });
    const secoes = S.material.map((s, i) => P.realcarBlocos(h('section', { class: 'mat-sec', 'data-i': i }, h('h3', null, s.titulo), h('div', { html: s.html }))));
    const indice = h('nav', { class: 'mat-indice' }, busca, S.material.map((s, i) =>
      h('button', { 'data-i': i, onclick: () => secoes[i].scrollIntoView({ behavior: 'smooth' }) }, s.titulo)));
    busca.addEventListener('input', () => {
      const t = P.norm(busca.value);
      secoes.forEach((sec, i) => {
        const vis = !t || P.norm(sec.textContent).includes(t);
        sec.classList.toggle('oculto', !vis);
        indice.querySelector('[data-i="' + i + '"]').classList.toggle('oculto', !vis);
      });
    });
    return h('div', { class: 'material' }, indice, h('div', null,
      h('div', { class: 'alerta info mat-aviso' }, 'Resumo dos conceitos trabalhados nas aulas. Ele ajuda a raciocinar, mas não traz as respostas das questões.'),
      secoes));
  }

  function montarSnippets() {
    const grupos = S.snippets || [];
    let filtroGrupo = '';
    const busca = h('input', { type: 'search', placeholder: 'Buscar função (ex.: DATEDIFF, COUNT)…', 'aria-label': 'Buscar função' });
    const lista = h('div');
    const chips = h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } });
    const desenhar = () => {
      const t = P.norm(busca.value);
      P.set(chips, [['', 'Todos']].concat(grupos.map(g => [g.grupo, g.grupo])).map(([v, rot]) =>
        h('button', { class: 'snip-chip' + (filtroGrupo === v ? ' ativo' : ''), type: 'button', onclick: () => { filtroGrupo = v; desenhar(); } }, rot)));
      P.set(lista, grupos.filter(g => !filtroGrupo || g.grupo === filtroGrupo).map(g => {
        const itens = g.itens.filter(it => !t || P.norm(it.titulo + ' ' + it.codigo).includes(t));
        if (!itens.length) return null;
        return h('section', { class: 'snip-grupo' }, h('h3', null, g.grupo), h('div', { class: 'snip-grade' }, itens.map(it =>
          h('div', { class: 'snip' }, h('h4', null, it.titulo), h('pre', { class: 'sql', html: P.realcarSQL(it.codigo) })))));
      }));
      if (!lista.childElementCount) lista.append(h('p', { class: 'muted' }, 'Nenhuma função encontrada.'));
    };
    busca.addEventListener('input', desenhar);
    desenhar();
    return h('div', { class: 'snip-wrap' },
      h('div', { class: 'alerta info mat-aviso' }, 'Exemplos de funções T-SQL com dados genéricos. O comentário após “--” mostra o resultado.'),
      h('div', { class: 'snip-filtros' }, busca, chips), lista);
  }

  // ============================================================
  //  Relógio
  // ============================================================
  function tick() {
    if (S.finalizado) return;
    const rest = S.fimMs - agoraServ();
    const rel = $('#t-relogio');
    rel.textContent = P.fmtDur(rest);
    const minRest = Math.max(0, Math.ceil(rest / 60000));
    if (rel.dataset.min !== String(minRest)) { rel.dataset.min = String(minRest); rel.setAttribute('aria-label', 'Tempo restante: ' + minRest + ' minuto' + (minRest === 1 ? '' : 's') + '. Término às ' + P.fmtHora(S.fimMs)); }
    rel.classList.toggle('alerta5', rest < 5 * 60000 && rest >= 60000);
    rel.classList.toggle('alerta1', rest < 60000);
    [[10, 'Faltam 10 minutos.'], [5, 'Faltam 5 minutos. Revise suas respostas.'], [1, 'Falta 1 minuto! A prova será enviada automaticamente.']].forEach(([m, msg]) => {
      if (rest <= m * 60000 && rest > (m * 60000 - 30000) && !S.avisos[m]) { S.avisos[m] = true; P.toast(msg, 'aviso', 6000); }
    });
    if (rest < 90000 && !S.syncPreFinal) { S.syncPreFinal = true; setTimeout(() => sincronizar(true), Math.random() * 40000); }
    if (rest <= 0 && !S.finalizando) finalizar('tempo');
  }

  // ============================================================
  //  Sincronização com o servidor
  // ============================================================
  function setStatusSalv(st, quando) {
    const el = $('#t-salv');
    el.classList.toggle('erro', st === 'erro');
    el.textContent = st === 'salvando' ? 'Salvando…' : st === 'erro' ? '⚠ Sem conexão — respostas guardadas neste navegador'
      : st === 'pendente' ? (S.ultimaSync ? 'Alterações guardadas localmente' : '—')
        : 'Salvo no servidor às ' + P.fmtHora(quando || Date.now());
  }

  function cicloSync() {
    if (S.finalizando || S.sincronizando) return;
    const desde = Date.now() - S.ultimaTentativa;
    if ((S.pendentes.length && desde > 12000) || (S.sujo && desde > 45000)) sincronizar();
  }

  async function sincronizar(forcar) {
    if (S.sincronizando || S.finalizando || !S.token) return;
    if (!forcar && !S.sujo && !S.pendentes.length) return;
    S.sincronizando = true;
    S.ultimaTentativa = Date.now();
    const evs = S.pendentes.slice();
    const enviarResp = S.sujo || forcar;
    S.sujo = false;
    setStatusSalv('salvando');
    try {
      const r = await P.api('sincronizar', { matricula: S.matricula, token: S.token, respostas: enviarResp ? S.respostas : undefined, eventos: evs }, { tentativas: 0, timeout: 25000 });
      S.pendentes.splice(0, evs.length);
      S.ultimaSync = Date.now();
      if (r.fim && r.fim !== S.fimMs) {
        S.fimMs = r.fim; S.avisos = {}; S.syncPreFinal = false;
        P.toast('Atenção: o horário de término foi alterado para ' + P.fmtHora(r.fim) + '.', 'aviso', 8000);
      }
      if (Array.isArray(r.anulados)) aplicarAnulados(r.anulados);
      if (r.encerrada) return encerradaPeloProfessor(r);
      setStatusSalv(r.salvo || !enviarResp ? 'salvo' : 'pendente', r.agora - S.offset);
    } catch (e) {
      if (enviarResp) S.sujo = true;
      if (e.sessaoInvalida) return sessaoInvalida(e.message);
      setStatusSalv('erro');
    } finally {
      S.sincronizando = false;
      salvarLocal();
    }
  }

  function enviarBeacon() {
    if (!S.token || S.finalizado || S.finalizando) return;
    try {
      const corpo = JSON.stringify({ acao: 'sincronizar', matricula: S.matricula, token: S.token, respostas: S.respostas, eventos: S.pendentes });
      if (navigator.sendBeacon && navigator.sendBeacon(window.PROVA_CONFIG.API_URL, new Blob([corpo], { type: 'text/plain;charset=utf-8' }))) {
        S.pendentes = [];
        salvarLocal(true);
      }
    } catch (e) { }
  }

  // ============================================================
  //  Câmera: exigida para iniciar; o professor pode vê-la ao vivo (nada é gravado)
  // ============================================================
  const CAM = { modo: null, stream: null, pc: null, idAtual: null, timer: null, offEm: null, consultando: false, parId: null, celOk: false, parTimer: null, camId: null, micId: null, pararMedidor: null };
  const camLocalAtiva = () => !!(CAM.stream && CAM.stream.getVideoTracks().some(t => t.readyState === 'live'));
  const camAtiva = () => (CAM.modo === 'celular' ? CAM.celOk : camLocalAtiva());
  function mostrarCamEntrada(ok, msg, origem) {
    const est = $('#cam-estado');
    est.textContent = ok ? (origem === 'celular' ? 'ligada (celular)' : 'ligada') : 'desligada';
    est.className = 'pilula ' + (ok ? 'verde' : '');
    $('#btn-camera').textContent = ok && origem !== 'celular' ? '✔ Câmera deste computador ativa' : '📷 Usar a câmera deste computador';
    $('#btn-cam-celular').textContent = ok && origem === 'celular' ? '✔ Câmera do celular ativa' : '📱 Usar a câmera do celular';
    $('#cam-previa').classList.toggle('oculto', !(ok && origem === 'local'));
    if (!(ok && origem === 'local')) { $('#cam-disp').classList.add('oculto'); if (CAM.pararMedidor) { CAM.pararMedidor(); CAM.pararMedidor = null; } }
    P.set($('#cam-erro'), msg ? h('div', { class: 'alerta erro', role: 'alert' }, msg) : null);
    if (ok) P.set($('#l-erro'));
  }
  function pararPareamento() { clearInterval(CAM.parTimer); CAM.parTimer = null; }
  async function ativarCameraEntrada() {
    const b = $('#btn-camera');
    b.disabled = true;
    try {
      let st = await P.Cam.ligar({ camId: CAM.camId, micId: CAM.micId });
      let d = await P.Cam.listar();
      // o navegador pode ter escolhido uma câmera virtual (OBS etc.): se houver uma real, usa a real
      const vt = st.getVideoTracks()[0];
      if (!CAM.camId && vt && P.Cam.ehVirtual(vt.label)) {
        const real = d.cams.find(c => !c.virtual);
        if (real) { st.getTracks().forEach(t => t.stop()); st = await P.Cam.ligar({ camId: real.id }); d = await P.Cam.listar(); }
      }
      pararPareamento(); P.set($('#cam-par-entrada'));
      CAM.modo = 'local'; CAM.celOk = false;
      aplicarStreamEntrada(st, d);
      P.anunciar('Câmera deste computador ativada' + (st.getAudioTracks().length ? ', com microfone.' : ', mas sem microfone.') + ' Confira a câmera e o microfone escolhidos.');
    } catch (e) { mostrarCamEntrada(false, e.message); }
    finally { b.disabled = false; }
  }
  function aplicarStreamEntrada(st, d) {
    usarStream(st);
    $('#cam-previa').srcObject = st;
    mostrarCamEntrada(true, null, 'local');
    preencherDispositivos(d);
    if (CAM.pararMedidor) CAM.pararMedidor();
    CAM.pararMedidor = P.Cam.medidor(st, $('#mic-barra'));
  }
  /** Mostra as listas de câmeras e microfones, com a que está em uso selecionada. */
  function preencherDispositivos(d) {
    const vt = CAM.stream && CAM.stream.getVideoTracks()[0], at = CAM.stream && CAM.stream.getAudioTracks()[0];
    const cfgV = vt && vt.getSettings ? vt.getSettings() : {}, cfgA = at && at.getSettings ? at.getSettings() : {};
    let idV = cfgV.deviceId || '', idA = cfgA.deviceId || '';
    if (!idV && vt) { const c = d.cams.find(x => x.nome === vt.label); if (c) idV = c.id; }
    if (!idA && at) { const m = d.mics.find(x => x.nome === at.label); if (m) idA = m.id; }
    CAM.camId = idV || CAM.camId; CAM.micId = at ? (idA || CAM.micId) : null;
    const sc = $('#sel-cam'), sm = $('#sel-mic');
    P.set(sc, d.cams.map(c => h('option', { value: c.id }, c.nome + (c.virtual ? ' (câmera virtual)' : ''))));
    if (idV) sc.value = idV;
    P.set(sm, d.mics.length ? d.mics.map(m => h('option', { value: m.id }, m.nome)) : h('option', { value: '' }, 'Nenhum microfone encontrado'));
    if (at && idA) sm.value = idA;
    sm.disabled = !d.mics.length;
    $('#cam-disp').classList.remove('oculto');
    const virtual = vt && P.Cam.ehVirtual(vt.label);
    P.set($('#cam-aviso'),
      virtual ? h('div', { class: 'alerta aviso', role: 'alert' }, h('b', null, 'Esta parece ser uma câmera virtual'), ' (programa como OBS, que pode exibir outro vídeo). Escolha a câmera real na lista acima. Se continuar com ela, o professor será avisado.') : null,
      !at ? h('div', { class: 'alerta aviso', role: 'alert' }, h('b', null, 'Microfone não disponível.'), ' Permita o microfone para este site (ícone na barra de endereço) e clique de novo em “Usar a câmera deste computador”. Sem microfone, a prova inicia, mas o professor é avisado.') : null);
    $('#mic-rot').textContent = at ? 'Fale algo para testar o microfone:' : 'Sem microfone.';
  }
  async function trocarDispositivo() {
    const camId = $('#sel-cam').value || null, micId = $('#sel-mic').value || null;
    const sc = $('#sel-cam'), sm = $('#sel-mic');
    sc.disabled = sm.disabled = true;
    if (CAM.stream) { CAM.stream.getTracks().forEach(t => t.stop()); }
    try {
      const st = await P.Cam.ligar({ camId, micId });
      CAM.camId = camId; CAM.micId = micId;
      aplicarStreamEntrada(st, await P.Cam.listar());
      P.anunciar('Dispositivo alterado.');
    } catch (e) {
      CAM.stream = null;
      mostrarCamEntrada(false, e.message);
    } finally { sc.disabled = false; sm.disabled = !sm.options.length || !sm.options[0].value; }
  }
  /** Descrição da câmera para o registro do professor (nome, câmera virtual, microfone). */
  function camInfo() {
    if (CAM.modo !== 'local' || !CAM.stream) return undefined;
    const vt = CAM.stream.getVideoTracks()[0], at = CAM.stream.getAudioTracks()[0];
    return { nome: vt ? vt.label : '', virtual: !!(vt && P.Cam.ehVirtual(vt.label)), microfone: !!at, mic: at ? at.label : '' };
  }
  /** Gera o QR code/código, mostra no contêiner e espera o celular conectar. */
  async function parearCelular(cont, naProva, aoConectar) {
    const mat = naProva ? S.matricula : normMat($('#in-mat').value);
    if (!/^[A-Z0-9.\-\/_]{3,20}$/.test(mat)) { P.set(cont, h('div', { class: 'alerta erro', role: 'alert' }, 'Preencha sua matrícula antes de parear o celular.')); return; }
    pararPareamento();
    P.set(cont, h('p', { class: 'peq muted' }, 'Gerando o código…'));
    let r;
    try { r = await P.api('cam_par_novo', { matricula: mat, token: naProva ? S.token : undefined }, { tentativas: 1 }); }
    catch (e) { P.set(cont, h('div', { class: 'alerta erro', role: 'alert' }, e.message)); return; }
    const base = location.href.replace(/[?#].*$/, '').replace(/[^/]*$/, '');
    const url = base + 'celular.html?c=' + r.codigo;
    let svg = '';
    try { const q = window.qrcode(0, 'M'); q.addData(url); q.make(); svg = q.createSvgTag({ cellSize: 4, margin: 2, scalable: true, alt: 'QR code para abrir a câmera da prova no celular' }); } catch (e) { }
    const est = h('p', { class: 'peq', role: 'status', 'aria-live': 'polite' }, 'Aguardando o celular…');
    P.set(cont, h('div', { class: 'cam-par' },
      h('div', { class: 'qr', html: svg }),
      h('div', null,
        h('p', { class: 'peq', style: { margin: '0 0 4px' } }, 'No celular, aponte a câmera para o QR code (ou abra o endereço abaixo e digite o código):'),
        h('div', { class: 'cod', 'aria-label': 'Código de pareamento: ' + r.codigo.split('').join(' ') }, r.codigo),
        h('div', { class: 'url' }, url),
        h('p', { class: 'peq muted', style: { margin: '6px 0 0' } }, 'Use os dados móveis ou o Wi-Fi do celular. O código vale por 15 minutos.'),
        est)));
    CAM.parTimer = setInterval(async () => {
      try {
        const st = await P.api('cam_par_status', { matricula: mat, parId: r.parId }, { tentativas: 0, timeout: 12000 });
        if (st.substituido) { pararPareamento(); est.textContent = 'Este código foi substituído por um novo pareamento.'; return; }
        if (st.ok) {
          pararPareamento();
          if (CAM.stream) { CAM.stream.getTracks().forEach(t => t.stop()); CAM.stream = null; }
          CAM.modo = 'celular'; CAM.parId = r.parId; CAM.celOk = true;
          est.textContent = '✔ Celular conectado. A câmera da prova é a do celular.';
          P.anunciar('Celular conectado. A câmera da prova é a do celular.');
          aoConectar && aoConectar();
        } else if (st.conectado) est.textContent = 'Celular conectado. Permita a câmera no celular…';
      } catch (e) { }
    }, 3000);
  }
  function parearCelularNaProva() {
    const cont = h('div', null);
    const m = P.modal({ titulo: 'Usar a câmera do celular', corpo: h('div', null,
      h('p', { class: 'peq' }, 'A câmera do celular substitui a deste computador. Apoie o celular de modo que mostre você e a tela, e deixe a página dele aberta até o fim da prova.'), cont),
      botoes: [{ texto: 'Fechar', valor: false }] });
    let fechado = false;
    m.then(() => { fechado = true; if (CAM.modo !== 'celular' || !CAM.celOk) pararPareamento(); });
    parearCelular(cont, true, () => {
      atualizarMini(); camVoltou(); consultarSinal();
      setTimeout(() => { if (!fechado) { const b = document.querySelector('.modal button'); if (b) b.click(); } }, 1200);
    });
  }
  function atualizarMini() {
    const el = $('#cam-mini');
    const cel = CAM.modo === 'celular';
    el.classList.toggle('cel', cel);
    el.querySelector('.cam-mini-txt').textContent = cel ? '📱 Câmera do celular' : '';
    el.title = cel ? 'A câmera da prova é a do celular (só ao vivo, nada é gravado)' : 'Sua câmera (só ao vivo, nada é gravado)';
  }
  function usarStream(st) {
    if (CAM.stream && CAM.stream !== st) CAM.stream.getTracks().forEach(t => t.stop());
    CAM.stream = st;
    const t = st.getVideoTracks()[0];
    if (!t) return;
    let tMudo = null;
    t.addEventListener('ended', () => { if (CAM.modo === 'local' && CAM.stream === st) camCaiu('a câmera foi desligada ou desconectada'); });
    t.addEventListener('mute', () => { clearTimeout(tMudo); tMudo = setTimeout(() => { if (t.muted && CAM.modo === 'local' && CAM.stream === st) camCaiu('a câmera parou de enviar imagem'); }, 4000); });
    t.addEventListener('unmute', () => { clearTimeout(tMudo); if (CAM.offEm && camAtiva()) camVoltou(); });
    const mini = $('#cam-mini video');
    if (mini) mini.srcObject = st;
    P.Cam.trocarTrilhas(CAM.pc, st);
  }
  function iniciarCameraProva() {
    if (CAM.pararMedidor) { CAM.pararMedidor(); CAM.pararMedidor = null; }
    if (!CAM.modo && !S.camExigida) return;
    atualizarMini();
    if (camAtiva()) $('#cam-mini').classList.remove('oculto');
    else if (S.camExigida) camCaiu('a prova foi aberta sem a câmera ligada');
    clearInterval(CAM.timer);
    CAM.timer = setInterval(consultarSinal, 6000);
    setTimeout(consultarSinal, 1500);
  }
  function camCaiu(detalhe) {
    if (!S.emProva || S.finalizando || CAM.offEm) return;
    CAM.offEm = Date.now();
    if (S.camExigida) { registrar('camera_desligada', detalhe); avisoEvento(CAM.modo === 'celular' ? 'Câmera do celular parou' : 'Câmera desligada'); }
    $('#cam-off b').textContent = CAM.modo === 'celular' ? 'A câmera do celular parou de responder.' : 'A câmera foi desligada.';
    $('#cam-off').classList.toggle('oculto', !S.camExigida);
    $('#cam-mini').classList.add('oculto');
    encerrarVista();
  }
  function camVoltou() {
    if (!CAM.offEm) { $('#cam-mini').classList.remove('oculto'); return; }
    if (S.camExigida) registrar('camera_religada', CAM.modo === 'celular' ? 'câmera do celular voltou' : 'câmera reativada', Date.now() - CAM.offEm);
    CAM.offEm = null;
    $('#cam-off').classList.add('oculto');
    atualizarMini();
    $('#cam-mini').classList.remove('oculto');
    sincronizar();
  }
  async function religarCamera() {
    const b = $('#btn-cam-religar');
    b.disabled = true;
    try { const st = await P.Cam.ligar({ camId: CAM.camId, micId: CAM.micId }); pararPareamento(); CAM.modo = 'local'; CAM.celOk = false; $('#cam-vista').classList.add('oculto'); usarStream(st); camVoltou(); consultarSinal(); P.anunciar('Câmera reativada.'); }
    catch (e) { P.toast(e.message, 'erro', 8000); }
    finally { b.disabled = false; }
  }
  async function consultarSinal() {
    if (!S.emProva || S.finalizando || CAM.consultando) return;
    CAM.consultando = true;
    try {
      const r = await P.api('cam_sinal', { matricula: S.matricula, token: S.token, modo: CAM.modo || 'local' }, { tentativas: 0, timeout: 15000 });
      if (r.chat !== undefined) verVersaoChat(r.chat);
      if (CAM.modo === 'celular') {
        CAM.celOk = !!(r.celular && r.celular.ok);
        if (!CAM.celOk) camCaiu('a câmera do celular parou de responder (tela apagada, página fechada ou sem internet)');
        else if (CAM.offEm) camVoltou();
        const v = $('#cam-vista');
        v.textContent = '👁 O professor está vendo e ouvindo você pelo celular agora (ao vivo, sem gravação).';
        v.classList.toggle('oculto', !(r.vista && CAM.celOk));
        return;
      }
      if (r.fim && CAM.idAtual && (r.fim === CAM.idAtual || r.fim === 'fim')) encerrarVista();
      if (r.oferta && r.oferta.id !== CAM.idAtual) await responderOferta(r.oferta);
    } catch (e) { /* rede instável: tenta na próxima */ }
    finally { CAM.consultando = false; }
  }
  async function responderOferta(of) {
    encerrarVista();
    CAM.idAtual = of.id;
    if (!camLocalAtiva()) { P.api('cam_resposta', { matricula: S.matricula, token: S.token, id: of.id, erro: 'A câmera do aluno está desligada.' }, { tentativas: 1 }).catch(() => { }); return; }
    try {
      const r = await P.Cam.responder(CAM.stream, of.sdp);
      CAM.pc = r.pc;
      r.pc.addEventListener('connectionstatechange', () => {
        const st = r.pc.connectionState;
        if (st === 'connected') {
          const v = $('#cam-vista');
          v.textContent = '👁 O professor está ' + (CAM.stream && CAM.stream.getAudioTracks().length ? 'vendo e ouvindo você' : 'vendo sua câmera') + ' agora (ao vivo, sem gravação).';
          v.classList.remove('oculto');
        } else if (st === 'failed' || st === 'closed' || st === 'disconnected') { if (CAM.pc === r.pc) encerrarVista(); }
      });
      await P.api('cam_resposta', { matricula: S.matricula, token: S.token, id: of.id, sdp: r.sdp }, { tentativas: 1 });
    } catch (e) {
      P.api('cam_resposta', { matricula: S.matricula, token: S.token, id: of.id, erro: String(e.message || e) }, { tentativas: 0 }).catch(() => { });
    }
  }
  function encerrarVista() {
    if (CAM.pc) { try { CAM.pc.close(); } catch (e) { } CAM.pc = null; }
    $('#cam-vista').classList.add('oculto');
  }
  function pararCamera() {
    pararChat();
    clearInterval(CAM.timer); CAM.timer = null;
    pararPareamento();
    encerrarVista();
    if (CAM.stream) { CAM.stream.getTracks().forEach(t => t.stop()); CAM.stream = null; }
    ['#cam-mini', '#cam-off'].forEach(sel => { const el = $(sel); if (el) el.classList.add('oculto'); });
  }

  // ============================================================
  //  Chat com o professor. A versão das mensagens vem junto do sinal da câmera (sem requisição extra);
  //  sem câmera, uma consulta leve a cada 8 s. As mensagens só são baixadas quando a versão muda.
  // ============================================================
  const CHAT = { ativo: false, v: null, msgs: [], ids: new Set(), aberto: false, timer: null, buscando: false, pendente: false, naoLidas: 0 };
  function iniciarChat(r) {
    CHAT.ativo = !!r.chat;
    $('#btn-chat').classList.toggle('oculto', !CHAT.ativo);
    if (!CHAT.ativo) return;
    CHAT.v = null; CHAT.msgs = []; CHAT.ids = new Set(); CHAT.naoLidas = 0;
    buscarChat(true);
    clearInterval(CHAT.timer);
    CHAT.timer = setInterval(() => { if (!CAM.timer) sinalChat(); }, 8000);
  }
  function pararChat() {
    clearInterval(CHAT.timer); CHAT.timer = null;
    abrirChat(false);
    $('#btn-chat').classList.add('oculto');
  }
  async function sinalChat() {
    if (!S.emProva || S.finalizando) return;
    try { const r = await P.api('chat_sinal', { matricula: S.matricula, token: S.token }, { tentativas: 0, timeout: 12000 }); if (r.chat !== undefined) verVersaoChat(r.chat); } catch (e) { }
  }
  function verVersaoChat(v) { if (CHAT.ativo && v !== CHAT.v) buscarChat(false); }
  async function buscarChat(inicial) {
    if (CHAT.buscando) { CHAT.pendente = true; return; }
    CHAT.buscando = true;
    try {
      const r = await P.api('chat_listar', { matricula: S.matricula, token: S.token, marcarLidas: CHAT.aberto || undefined }, { tentativas: inicial ? 2 : 0, timeout: 15000 });
      CHAT.v = r.chat;
      const novas = (r.mensagens || []).filter(m => !CHAT.ids.has(m.id));
      CHAT.msgs = r.mensagens || [];
      CHAT.msgs.forEach(m => CHAT.ids.add(m.id));
      const doProf = novas.filter(m => m.de === 'prof');
      if (inicial) CHAT.naoLidas = doProf.filter(m => !m.lida && !m.todos).length;
      else if (doProf.length) {
        if (!CHAT.aberto) CHAT.naoLidas += doProf.length;
        const ult = doProf[doProf.length - 1];
        avisoChat(ult);
      }
      renderChat();
    } catch (e) { /* tenta na próxima versão */ }
    finally {
      CHAT.buscando = false;
      if (CHAT.pendente) { CHAT.pendente = false; buscarChat(false); }
    }
  }
  function bipe() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
      const c = new AC(), o = c.createOscillator(), g = c.createGain();
      o.frequency.value = 880; g.gain.setValueAtTime(.08, c.currentTime); g.gain.exponentialRampToValueAtTime(.0001, c.currentTime + .35);
      o.connect(g); g.connect(c.destination); o.start(); o.stop(c.currentTime + .36); setTimeout(() => c.close(), 600);
    } catch (e) { }
  }
  function avisoChat(m) {
    const rot = m.todos ? 'Aviso do professor para a turma' : 'Nova mensagem do professor';
    bipe();
    if (CHAT.aberto) { P.anunciar(rot + ': ' + m.texto); return; }
    P.toast('💬 ' + rot + ' — clique em “💬 Professor” no topo para ler.', 'aviso', 7000);
    const b = $('#btn-chat'); b.classList.remove('piscar'); void b.offsetWidth; b.classList.add('piscar');
  }
  const horaCurta = iso => { const d = new Date(iso); return isNaN(d) ? '' : String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  function renderChat() {
    const badge = $('#chat-badge');
    badge.textContent = CHAT.naoLidas; badge.classList.toggle('oculto', !CHAT.naoLidas);
    $('#btn-chat').setAttribute('aria-label', 'Mensagens com o professor' + (CHAT.naoLidas ? ', ' + CHAT.naoLidas + ' não lida' + (CHAT.naoLidas > 1 ? 's' : '') : ''));
    const lista = $('#chat-lista');
    const noFim = lista.scrollHeight - lista.scrollTop - lista.clientHeight < 40;
    P.set(lista, CHAT.msgs.length ? CHAT.msgs.map(m => h('div', { class: 'chat-msg ' + (m.todos ? 'todos' : m.de === 'aluno' ? 'eu' : 'outro') + (m.enviando ? ' enviando' : '') },
      m.texto,
      h('span', { class: 'meta' }, (m.todos ? '📢 Aviso para a turma · ' : m.de === 'aluno' ? 'Você · ' : 'Professor · ') + horaCurta(m.em) + (m.enviando ? ' · enviando…' : (m.de === 'aluno' && m.lida ? ' · ✓ visto' : '')))))
      : h('div', { class: 'chat-vazio' }, 'Nenhuma mensagem ainda. Se tiver uma dúvida sobre a prova, escreva abaixo.'));
    if (noFim || CHAT.aberto) lista.scrollTop = lista.scrollHeight;
  }
  function abrirChat(sim) {
    CHAT.aberto = !!sim;
    $('#chat-painel').classList.toggle('oculto', !sim);
    document.body.classList.toggle('chat-aberto', !!sim);
    $('#btn-chat').setAttribute('aria-expanded', sim ? 'true' : 'false');
    if (sim) {
      const tinha = CHAT.naoLidas;
      CHAT.naoLidas = 0; renderChat();
      if (tinha) buscarChat(false);   // marca como lidas no servidor
      $('#chat-texto').focus();
    }
  }
  async function enviarChat(ev) {
    ev.preventDefault();
    const ta = $('#chat-texto'), texto = ta.value.trim();
    if (!texto) return;
    if (texto.length > 1000) return P.toast('Mensagem muito longa (máximo de 1000 caracteres).', 'erro');
    const prov = { id: 'tmp' + P.uid(), de: 'aluno', texto, em: new Date(agoraServ()).toISOString(), enviando: true };
    CHAT.msgs.push(prov); renderChat();
    ta.value = ''; $('#chat-enviar').disabled = true;
    try {
      const r = await P.api('chat_enviar', { matricula: S.matricula, token: S.token, texto }, { tentativas: 1 });
      const i = CHAT.msgs.indexOf(prov);
      if (i >= 0) CHAT.msgs[i] = r.mensagem;
      CHAT.ids.add(r.mensagem.id);
      renderChat();
      P.anunciar('Mensagem enviada ao professor.');
    } catch (e) {
      CHAT.msgs = CHAT.msgs.filter(m => m !== prov); renderChat();
      if (!ta.value) ta.value = texto;
      P.toast(e.message, 'erro', 6000);
    } finally { $('#chat-enviar').disabled = false; ta.focus(); }
  }
  $('#btn-chat').addEventListener('click', () => abrirChat(!CHAT.aberto));
  $('#chat-fechar').addEventListener('click', () => { abrirChat(false); $('#btn-chat').focus(); });
  $('#chat-form').addEventListener('submit', enviarChat);
  $('#chat-texto').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#chat-form').requestSubmit(); } });
  $('#chat-painel').addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); abrirChat(false); $('#btn-chat').focus(); } });

  // ============================================================
  //  Monitoramento (tela cheia, abas, foco) e bloqueio de copiar/colar
  // ============================================================
  function registrar(tipo, detalhe, durMs) {
    if (!mon.ativo) return;
    const ev = { id: 'c' + Date.now().toString(36) + P.uid(), tipo, detalhe: detalhe || '', t: agoraServ(), dur: durMs !== undefined ? Math.round(durMs / 1000) : undefined };
    S.pendentes.push(ev);
    mesclarOcorrencias([ev]);
    salvarLocal(true);
  }

  // ---------- ocorrências visíveis para o aluno ----------
  function mesclarOcorrencias(evs) {
    evs.forEach(ev => {
      if (SUSPEITOS.includes(ev.tipo)) {
        if (!S.ocorrencias.some(o => o.id && o.id === ev.id)) S.ocorrencias.push({ id: ev.id, tipo: ev.tipo, t: ev.t, dur: undefined, anulada: !!ev.anulada });
      } else if (RETORNO[ev.tipo]) {
        const aberta = S.ocorrencias.slice().reverse().find(o => o.tipo === RETORNO[ev.tipo] && o.dur === undefined);
        if (aberta) aberta.dur = ev.dur;
      }
    });
    atualizarOcorrencias();
  }
  function aplicarAnulados(ids) {
    let mudou = false;
    S.ocorrencias.forEach(o => { const a = ids.includes(o.id); if (a !== !!o.anulada) { o.anulada = a; mudou = true; } });
    if (mudou) { atualizarOcorrencias(); salvarLocal(); P.toast('O professor revisou suas ocorrências.', 'ok', 5000); }
  }
  function atualizarOcorrencias() {
    const b = $('#btn-ocorr');
    if (!b) return;
    const n = S.ocorrencias.filter(o => !o.anulada).length;
    b.textContent = '⚠ Ocorrências: ' + n;
    b.classList.toggle('tem', n > 0);
    b.setAttribute('aria-label', n + ' ocorrência' + (n === 1 ? '' : 's') + ' registrada' + (n === 1 ? '' : 's') + '. Abrir a lista.');
  }
  function modalOcorrencias() {
    const lista = S.ocorrencias.slice().sort((a, b) => (a.t || 0) - (b.t || 0));
    const hora = t => { if (!t) return '—'; const d = new Date(t - S.offset); return d.toLocaleTimeString('pt-BR'); };
    const corpo = h('div', null,
      h('p', { class: 'peq' }, 'Estas são as ocorrências registradas pela plataforma e enviadas ao professor. Ele pode desconsiderar ocorrências justificadas (por exemplo, queda de energia ou problema no computador).'),
      lista.length ? h('table', { class: 'tab-ocorr' },
        h('caption', { class: 'sr-only' }, 'Ocorrências registradas'),
        h('thead', null, h('tr', null, ['Horário', 'Ocorrência', 'Duração', 'Situação'].map(c => h('th', { scope: 'col' }, c)))),
        h('tbody', null, lista.map(o => h('tr', { class: o.anulada ? 'anulada' : '' },
          h('td', null, hora(o.t)), h('td', null, NOME_OCORR[o.tipo] || o.tipo),
          h('td', null, o.dur === undefined ? (o.tipo === 'sem_tela_cheia' || o.tipo === 'retomada_outro_dispositivo' ? '—' : 'em andamento') : (o.dur >= 60 ? Math.floor(o.dur / 60) + ' min ' + (o.dur % 60) + ' s' : o.dur + ' s')),
          h('td', null, o.anulada ? h('span', { class: 'pilula verde' }, 'desconsiderada pelo professor') : h('span', { class: 'pilula ambar' }, 'registrada')))))) :
        h('div', { class: 'alerta ok' }, 'Nenhuma ocorrência registrada até agora.'));
    P.modal({ titulo: 'Ocorrências registradas (' + lista.filter(o => !o.anulada).length + ')', corpo, botoes: [{ texto: 'Fechar', classe: 'primario', valor: true }] });
  }
  let tAviso = null;
  function avisoEvento(msg) {
    const el = $('#aviso-evento');
    el.textContent = '⚠ ' + msg + ' (veja em Ocorrências)';
    P.anunciar('Ocorrência registrada: ' + msg, true);
    el.classList.remove('oculto');
    clearTimeout(tAviso);
    tAviso = setTimeout(() => el.classList.add('oculto'), 4500);
  }
  let ultimoBloq = 0;
  function bloquear(e, msg) {
    e.preventDefault();
    e.stopPropagation();
    if (Date.now() - ultimoBloq > 1500) { ultimoBloq = Date.now(); P.toast(msg, 'erro'); }
  }
  function mostrarOverlayFS() { if (fsSuportado() && !S.finalizando) $('#overlay-fs').classList.remove('oculto'); }
  function esconderOverlayFS() { $('#overlay-fs').classList.add('oculto'); }

  function ativarMonitoramento() {
    mon.ativo = true;
    const onFS = () => {
      if (!mon.ativo) return;
      if (!fsElemento()) {
        mon.fsSaidaEm = Date.now();
        registrar('saida_tela_cheia', 'saiu da tela cheia');
        mostrarOverlayFS();
        setTimeout(() => { const b = $('#btn-volta-fs'); if (b && !$('#overlay-fs').classList.contains('oculto')) b.focus(); }, 50);
      } else {
        if (mon.fsSaidaEm) { registrar('retorno_tela_cheia', 'voltou para a tela cheia', Date.now() - mon.fsSaidaEm); avisoEvento('Saída da tela cheia registrada'); }
        mon.fsSaidaEm = null;
        esconderOverlayFS();
      }
    };
    document.addEventListener('fullscreenchange', onFS);
    document.addEventListener('webkitfullscreenchange', onFS);

    document.addEventListener('visibilitychange', () => {
      if (!mon.ativo) return;
      if (document.hidden) {
        mon.ocultaEm = Date.now();
        registrar('aba_oculta', 'trocou de aba ou minimizou a janela');
      } else if (mon.ocultaEm) {
        registrar('aba_visivel', 'voltou para a prova', Date.now() - mon.ocultaEm);
        mon.ocultaEm = null;
        avisoEvento('Troca de aba / minimização registrada');
        sincronizar();
      }
    });
    window.addEventListener('blur', () => {
      setTimeout(() => {
        if (!mon.ativo || document.hidden || document.hasFocus() || mon.focoEm) return;
        mon.focoEm = Date.now();
        registrar('perda_foco', 'a janela da prova perdeu o foco (outro programa ou janela)');
      }, 250);
    });
    window.addEventListener('focus', () => {
      if (!mon.ativo || !mon.focoEm) return;
      registrar('retorno_foco', 'a janela da prova recuperou o foco', Date.now() - mon.focoEm);
      mon.focoEm = null;
      avisoEvento('Perda de foco da janela registrada');
    });

    const MSG = 'Copiar, recortar e colar estão bloqueados durante a prova.';
    ['copy', 'cut', 'paste'].forEach(t => document.addEventListener(t, e => { if (mon.ativo) bloquear(e, MSG); }, true));
    document.addEventListener('beforeinput', e => { if (mon.ativo && /^insertFrom(Paste|Drop|Yank)/.test(e.inputType || '')) bloquear(e, MSG); }, true);
    document.addEventListener('drop', e => { if (mon.ativo) bloquear(e, 'Arrastar conteúdo externo para a prova está bloqueado.'); }, true);
    document.addEventListener('dragstart', e => { if (mon.ativo) e.preventDefault(); }, true);
    document.addEventListener('contextmenu', e => { if (mon.ativo) e.preventDefault(); }, true);
    document.addEventListener('keydown', e => {
      if (!mon.ativo) return;
      const k = (e.key || '').toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      if ((mod && ['c', 'v', 'x'].includes(k)) || (e.shiftKey && k === 'insert') || (mod && k === 'insert') || (e.shiftKey && k === 'delete')) return bloquear(e, MSG);
      if ((mod && ['p', 's', 'u'].includes(k)) || k === 'f12' || (mod && e.shiftKey && ['i', 'j', 'c', 'k'].includes(k))) return bloquear(e, 'Atalho bloqueado durante a prova.');
    }, true);
    window.addEventListener('beforeunload', e => { if (mon.ativo && !S.finalizado) { e.preventDefault(); e.returnValue = ''; } });
    window.addEventListener('pagehide', enviarBeacon);
  }

  // ============================================================
  //  Finalização
  // ============================================================
  async function confirmarFinalizar() {
    if (S.finalizando) return;
    const brancas = [], incompletas = [];
    S.questoes.forEach((q, i) => {
      const r = S.respostas[q.id];
      if (!W.respondida(q, r)) brancas.push(i + 1);
      else if (W.incompleta(q, r)) incompletas.push(i + 1);
    });
    const corpo = h('div', null,
      h('p', null, 'Depois de enviar, não será possível alterar as respostas.'),
      brancas.length ? h('div', { class: 'alerta aviso' }, 'Questões em branco: ', h('b', null, brancas.join(', '))) : h('div', { class: 'alerta ok' }, 'Todas as questões têm resposta.'),
      incompletas.length ? h('div', { class: 'alerta aviso' }, 'Questões incompletas: ', h('b', null, incompletas.join(', '))) : null);
    const ok = await P.modal({ titulo: 'Finalizar e enviar a prova?', corpo, botoes: [{ texto: 'Voltar à prova', valor: false }, { texto: 'Enviar agora', classe: 'sucesso', valor: true }] });
    if (ok) finalizar('aluno');
  }

  function telaEnvio(titulo, msg, comSpinner, acoes) {
    $('#overlay-envio').classList.remove('oculto');
    $('#env-titulo').textContent = titulo;
    $('#env-msg').textContent = msg;
    $('#env-spin').classList.toggle('oculto', !comSpinner);
    P.set($('#env-acoes'), acoes || []);
  }
  const botaoBaixar = () => h('button', { class: 'btn', style: { marginTop: '12px' }, onclick: () => baixarArquivo() }, 'Baixar meu arquivo de prova');
  const naoRepetir = e => e.sessaoInvalida || /bloquead|não encontrada|outro dispositivo|já foi enviada/i.test(e.message || '');

  async function finalizar(motivo) {
    if (S.finalizando) return;
    S.finalizando = true;
    mon.ativo = false;
    pararCamera();
    esconderOverlayFS();
    salvarLocal(true);
    telaEnvio(motivo === 'tempo' ? 'Tempo esgotado' : 'Enviando sua prova…',
      motivo === 'tempo' ? 'A prova foi bloqueada e está sendo enviada automaticamente. Não feche esta janela.' : 'Não feche esta janela.', true);
    if (motivo === 'tempo') await P.sleep(Math.random() * 6000); // espalha os envios simultâneos
    let arquivoHtml = null;
    try { arquivoHtml = await gerarHtml(dadosArquivo(), true); } catch (e) { }
    let tent = 0;
    while (true) {
      try {
        const r = await P.api('finalizar', { matricula: S.matricula, token: S.token, respostas: S.respostas, eventos: S.pendentes, motivo, arquivoHtml: tent < 3 ? arquivoHtml : null }, { tentativas: 0, timeout: 60000 });
        S.pendentes = [];
        S.codigo = r.codigo;
        S.envio = r.envio || new Date().toISOString();
        break;
      } catch (e) {
        if (naoRepetir(e)) {
          telaEnvio('Não foi possível enviar', e.message + ' Baixe seu arquivo e procure o professor.', false, [botaoBaixar()]);
          return;
        }
        tent++;
        if (tent >= 40) {
          telaEnvio('Não foi possível enviar', 'O servidor não respondeu. Baixe seu arquivo agora e entregue-o ao professor.', false, [botaoBaixar(), h('button', { class: 'btn primario', style: { marginTop: '12px', marginLeft: '8px' }, onclick: () => { S.finalizando = false; finalizar(motivo); } }, 'Tentar de novo')]);
          return;
        }
        telaEnvio('Tentando enviar…', 'Falha de comunicação (tentativa ' + tent + '). Tentando de novo automaticamente. Suas respostas estão guardadas neste navegador.', true, [botaoBaixar()]);
        await P.sleep(Math.min(20000, 2500 * tent));
      }
    }
    S.finalizado = true;
    salvarLocal(true);
    mostrarFim(motivo);
  }

  function mostrarFim(motivo, msgExtra) {
    sairTelaCheia();
    $('#overlay-envio').classList.add('oculto');
    $('#overlay-fs').classList.add('oculto');
    $('#aviso-evento').classList.add('oculto');
    $('#tela-prova').classList.add('oculto');
    const fim = $('#tela-fim');
    fim.classList.remove('oculto');
    P.set(fim, h('div', { class: 'fim' }, h('div', { class: 'cartao', style: { borderTop: '4px solid var(--bordo)' } },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '14px', marginBottom: '14px' } },
        h('img', { src: 'img/uepa-logo.png', alt: 'UEPA', style: { height: '64px' } }),
        h('div', null, h('div', { class: 'peq', style: { fontWeight: '700', color: 'var(--bordo)', textTransform: 'uppercase', letterSpacing: '.06em' } }, 'Universidade do Estado do Pará'),
          h('div', { class: 'peq muted' }, (S.cfg ? S.cfg.disciplina + ' · Turma ' + S.cfg.turma : '')))),
      h('div', { class: 'pilula verde', style: { marginBottom: '12px' } }, '✓ Prova recebida pelo servidor'),
      h('h1', null, motivo === 'tempo' ? 'Tempo esgotado: prova enviada' : 'Prova enviada com sucesso'),
      msgExtra ? h('div', { class: 'alerta info' }, msgExtra) : null,
      h('p', null, S.nome + ' · Matrícula ' + S.matricula + ' · ' + S.nomeTipo + ' · enviada em ' + P.fmtDataHora(S.envio)),
      S.integrantes.length ? h('p', { class: 'peq' }, 'Grupo: ' + S.integrantes.map(i => i.nome + ' (' + i.matricula + ')').join(', ') + '. Cada integrante consulta com a própria matrícula e o código abaixo.') : null,
      S.codigo ? [h('p', { style: { marginTop: '18px', marginBottom: '0' } }, h('b', null, 'Seu código de consulta:')),
      h('div', { class: 'codigo-grande' }, S.codigo),
      h('p', { class: 'peq muted' }, 'Anote este código. Com ele e sua matrícula você verá a correção na página de consulta, quando o professor liberar os resultados.')] : null,
      h('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '16px' } },
        h('button', { class: 'btn primario', onclick: () => baixarArquivo() }, 'Baixar meu arquivo de prova'),
        h('a', { class: 'btn', href: 'consulta.html' }, 'Página de consulta')))));
    window.scrollTo(0, 0);
  }

  function encerradaPeloProfessor(r) {
    mon.ativo = false;
    pararCamera();
    S.finalizando = true;
    if (r.status === 'bloqueada') {
      telaEnvio('Acesso bloqueado', 'O professor bloqueou o acesso desta prova. Baixe seu arquivo e procure-o.', false, [botaoBaixar()]);
      return;
    }
    S.finalizado = true;
    S.codigo = r.codigo || S.codigo;
    S.envio = r.envio || new Date().toISOString();
    salvarLocal(true);
    mostrarFim('professor', 'Sua prova foi encerrada pelo professor. Valeram as respostas da última gravação no servidor.');
  }

  function sessaoInvalida(msg) {
    mon.ativo = false;
    pararCamera();
    S.finalizando = true;
    telaEnvio('Sessão encerrada', msg + ' Se não foi você, avise o professor imediatamente.', false, [botaoBaixar()]);
  }

  // ============================================================
  //  Arquivo do aluno (HTML autossuficiente)
  // ============================================================
  async function sha256(txt) {
    try {
      const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(txt));
      return Array.from(new Uint8Array(b)).map(x => x.toString(16).padStart(2, '0')).join('');
    } catch (e) { return '(indisponível neste navegador)'; }
  }

  function dadosArquivo(fonte) {
    return fonte ? {
      nome: fonte.nome, matricula: normMat($('#in-mat').value), questoes: fonte.questoes, respostas: fonte.respostas,
      codigo: fonte.codigo, envio: fonte.envio, cfg: fonte.cfg || S.cfg || {}, integrantes: fonte.integrantes || [], nomeTipo: fonte.nomeTipo, ocorrencias: fonte.ocorrencias || []
    } : { nome: S.nome, matricula: S.matricula, questoes: S.questoes, respostas: S.respostas, codigo: S.codigo, envio: S.envio, cfg: S.cfg || {}, integrantes: S.integrantes || [], nomeTipo: S.nomeTipo, ocorrencias: S.ocorrencias };
  }

  async function baixarArquivo(fonte) {
    const d = dadosArquivo(fonte);
    P.baixar('prova_BD3_' + (d.matricula || 'aluno') + '.html', await gerarHtml(d, false), 'text/html;charset=utf-8');
  }

  async function gerarHtml(d, copiaServidor) {
    const E = P.esc;
    const hash = await sha256(JSON.stringify(d.respostas));
    const blocos = d.questoes.map((q, i) => {
      const r = d.respostas[q.id];
      let resp;
      if (q.tipo === 'objetiva') {
        resp = '<ol type="A" class="ops">' + q.opcoes.map(op => '<li' + (op.id === r ? ' class="marcada"' : '') + '>' + E(op.texto) + (op.id === r ? ' <b>← marcada</b>' : '') + '</li>').join('') + '</ol>' + (r ? '' : '<p class="branco">(em branco)</p>');
      } else if (q.tipo === 'der') {
        resp = (W.respondida(q, r) ? '<div class="svg">' + W.derSVG(r) + '</div>' : '') + '<pre>' + E(W.texto(q, r)) + '</pre>';
      } else resp = '<pre>' + E(W.texto(q, r)) + '</pre>';
      return '<section><h2>Questão ' + (i + 1) + ' · ' + E(q.titulo) + ' <small>(' + E(P.rotuloTipo[q.tipo]) + ' · ' + P.fmtNota(q.valor) + ' pt)</small></h2>' +
        '<div class="enun">' + q.enunciado + '</div><h3>Resposta</h3>' + resp + '</section>';
    }).join('\n');
    const dados = JSON.stringify({ nome: d.nome, matricula: d.matricula, integrantes: d.integrantes, codigo: d.codigo, envio: d.envio, respostas: d.respostas }).replace(/</g, '\\u003c');
    const html = '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Prova ' + E(d.cfg.disciplina || '') + ' – ' + E(d.nome) + '</title><style>' +
      'body{font-family:Segoe UI,Arial,sans-serif;max-width:900px;margin:30px auto;padding:0 18px;color:#18212f;line-height:1.5}' +
      'header{border-bottom:3px solid #f0b400;margin-bottom:18px;padding-bottom:12px;display:flex;gap:18px;align-items:center}header img{height:96px}' +
      '.inst{font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:#7e3434;font-weight:700}h1{margin:0 0 6px;font-size:22px;color:#5a2226}' +
      'section{border-left:4px solid #7e3434 !important}h3{color:#7e3434 !important}.marcada{background:#fff6dc !important}.cod{background:#fff6dc !important;border:1px dashed #f0b400}' +
      'section{border:1px solid #dfe3ea;border-radius:8px;padding:14px 18px;margin:14px 0;break-inside:avoid}h2{font-size:16px;margin:0 0 8px}h2 small{color:#6b7790;font-weight:400}' +
      'h3{font-size:13px;text-transform:uppercase;letter-spacing:.05em;color:#1d4f91;margin:12px 0 6px}pre{white-space:pre-wrap;background:#f5f6f8;padding:10px;border-radius:6px;font-family:Consolas,monospace;font-size:13px}' +
      'table{border-collapse:collapse;font-size:13px}td,th{border:1px solid #ccc;padding:3px 8px}.ops li{margin:3px 0}.marcada{background:#e8f0fb;font-weight:600}.branco{color:#a86400}' +
      '.svg svg{max-width:100%;height:auto;border:1px solid #dfe3ea;border-radius:6px}.cod{font-family:Consolas,monospace;font-size:20px;letter-spacing:.1em;background:#eef1f5;padding:4px 10px;border-radius:6px}' +
      'footer{margin-top:24px;font-size:12px;color:#6b7790;word-break:break-all}</style></head><body>' +
      '<header>' + (P.LOGO_UEPA ? '<img src="' + P.LOGO_UEPA + '" alt="UEPA">' : '') + '<div><div class="inst">Universidade do Estado do Pará</div><h1>' + E(d.cfg.disciplina || '') + ' · ' + E(d.cfg.titulo || 'Prova') + '</h1>' +
      '<div>Turma ' + E(d.cfg.turma || '') + ' · ' + E(d.cfg.professor || '') + '</div>' +
      '<div><b>' + E(d.nome) + '</b> · Matrícula ' + E(d.matricula) + '</div>' +
      (d.nomeTipo ? '<div>Prova: <b>' + E(d.nomeTipo) + '</b></div>' : '') +
      (d.integrantes && d.integrantes.length ? '<div>Grupo: ' + d.integrantes.map(i => E(i.nome) + ' (' + E(i.matricula) + ')').join(', ') + '</div>' : '') +
      '<div>' + (copiaServidor ? 'Cópia enviada ao servidor em ' + E(P.fmtDataHora(Date.now())) : d.envio ? 'Enviada em ' + E(P.fmtDataHora(d.envio)) : '<b>Atenção: arquivo gerado antes da confirmação de envio ao servidor.</b>') + '</div>' +
      (d.codigo ? '<div style="margin-top:6px">Código de consulta: <span class="cod">' + E(d.codigo) + '</span></div>' : '') + '</div></header>' +
      blocos + (d.ocorrencias && d.ocorrencias.length ? '<section><h2>Ocorrências registradas</h2><ul>' + d.ocorrencias.map(o => '<li>' + E(new Date(o.t || 0).toLocaleTimeString('pt-BR')) + ' · ' + E(NOME_OCORR[o.tipo] || o.tipo) + (o.dur !== undefined ? ' · ' + o.dur + ' s' : '') + (o.anulada ? ' · desconsiderada pelo professor' : '') + '</li>').join('') + '</ul></section>' : '') + '<footer>Arquivo gerado em ' + E(P.fmtDataHora(Date.now())) + '. SHA-256 das respostas: ' + hash + '</footer>' +
      '<script type="application/json" id="dados-prova">' + dados + '<\/script></body></html>';
    return html;
  }

  prepararLanding();
})();
