/**
 * Página do celular: vira a câmera da prova do computador (pareamento por QR code / código).
 * Envia sinais de vida ao servidor e responde às ofertas de vídeo ao vivo do professor. Nada é gravado.
 */
(function () {
  'use strict';
  const P = window.P, $ = s => document.querySelector(s), h = P.h;
  const SS = 'provaBD3av3:celular';
  const C = { token: null, matricula: null, stream: null, pc: null, idAtual: null, timer: null, frontal: true, lock: null, parado: false };

  const erro = msg => P.set($('#cel-erro'), msg ? h('div', { class: 'alerta erro', role: 'alert' }, msg) : null);
  const estado = (txt, cls) => { const e = $('#cel-estado'); e.textContent = txt; e.className = 'cel-estado ' + (cls || ''); };
  const camOk = () => !!(C.stream && C.stream.getVideoTracks().some(t => t.readyState === 'live' && !t.muted));

  async function conectar(codigo) {
    erro();
    try {
      const r = await P.api('cam_cel_conectar', { codigo }, { tentativas: 1 });
      C.token = r.celToken; C.matricula = r.matricula;
      try { sessionStorage.setItem(SS, JSON.stringify({ token: C.token, matricula: C.matricula })); } catch (e) { }
      history.replaceState(null, '', location.pathname);
      await iniciarCamera();
    } catch (e) { erro(e.message); mostrarCodigo(); }
  }
  function mostrarCodigo() { $('#cel-codigo').classList.remove('oculto'); $('#cel-camera').classList.add('oculto'); }

  async function ligarCamera() {
    if (C.stream) C.stream.getTracks().forEach(t => t.stop());
    const st = await P.Cam.ligar({ facingMode: C.frontal ? 'user' : 'environment' });
    C.stream = st;
    $('#cel-mic').textContent = st.getAudioTracks().length ? '🎤 Microfone ligado.' : '⚠ Microfone não disponível: permita o microfone para este site e toque em “Reativar câmera”.';
    $('#cel-video').srcObject = st;
    $('#cel-video').classList.toggle('espelho', C.frontal);
    const t = st.getVideoTracks()[0];
    t.addEventListener('ended', () => { if (!C.parado) { estado('A câmera foi desligada. Toque em “Reativar câmera”.', 'ruim'); $('#cel-religar').classList.remove('oculto'); sinal(); } });
    P.Cam.trocarTrilhas(C.pc, st);
    $('#cel-religar').classList.add('oculto');
  }
  async function iniciarCamera() {
    $('#cel-codigo').classList.add('oculto');
    $('#cel-camera').classList.remove('oculto');
    $('#cel-mat').textContent = 'Pareado com a prova da matrícula ' + C.matricula + '.';
    try { await ligarCamera(); } catch (e) { estado(e.message, 'ruim'); $('#cel-religar').classList.remove('oculto'); }
    manterTelaLigada();
    clearInterval(C.timer);
    C.timer = setInterval(sinal, 5000);
    sinal();
  }
  async function manterTelaLigada() {
    try { if ('wakeLock' in navigator && document.visibilityState === 'visible') C.lock = await navigator.wakeLock.request('screen'); } catch (e) { }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && C.token && !C.parado) { manterTelaLigada(); sinal(); } });

  let enviando = false;
  async function sinal() {
    if (!C.token || C.parado || enviando) return;
    enviando = true;
    try {
      const info = (C.frontal ? 'câmera frontal' : 'câmera traseira') + (C.stream && C.stream.getAudioTracks().length ? ', com microfone' : ', sem microfone');
      const r = await P.api('cam_cel_sinal', { celToken: C.token, ok: camOk(), info }, { tentativas: 0, timeout: 15000 });
      if (r.provaEncerrada) return parar('A prova foi encerrada. Você já pode fechar esta página.');
      if (r.substituido) return parar('Outro celular foi pareado a esta prova. Esta página foi desconectada.');
      if (camOk()) estado(r.emUso ? '● Câmera ligada e conectada à prova' : '● Câmera ligada. Volte ao computador e inicie a prova.', 'bom');
      if (r.fim && C.idAtual && (r.fim === C.idAtual || r.fim === 'fim')) encerrarVista();
      if (r.oferta && r.oferta.id !== C.idAtual) responder(r.oferta);
    } catch (e) {
      if (/expirado/i.test(e.message)) return parar(e.message);
      estado('Sem conexão com o servidor. Verifique a internet do celular; tentando de novo…', 'ruim');
    } finally { enviando = false; }
  }
  async function responder(of) {
    encerrarVista();
    C.idAtual = of.id;
    if (!camOk()) { P.api('cam_cel_resposta', { celToken: C.token, id: of.id, erro: 'A câmera do celular está desligada.' }, { tentativas: 0 }).catch(() => { }); return; }
    try {
      const r = await P.Cam.responder(C.stream, of.sdp);
      C.pc = r.pc;
      r.pc.addEventListener('connectionstatechange', () => {
        const st = r.pc.connectionState;
        if (st === 'connected') { $('#cel-vista').classList.remove('oculto'); P.api('cam_cel_vista', { celToken: C.token, vista: true }, { tentativas: 0 }).catch(() => { }); }
        else if ((st === 'failed' || st === 'closed' || st === 'disconnected') && C.pc === r.pc) encerrarVista();
      });
      await P.api('cam_cel_resposta', { celToken: C.token, id: of.id, sdp: r.sdp }, { tentativas: 1 });
    } catch (e) {
      P.api('cam_cel_resposta', { celToken: C.token, id: of.id, erro: String(e.message || e) }, { tentativas: 0 }).catch(() => { });
    }
  }
  function encerrarVista() {
    const havia = !!C.pc;
    if (C.pc) { try { C.pc.close(); } catch (e) { } C.pc = null; }
    $('#cel-vista').classList.add('oculto');
    if (havia && C.token) P.api('cam_cel_vista', { celToken: C.token, vista: false }, { tentativas: 0 }).catch(() => { });
  }
  function parar(msg) {
    C.parado = true;
    clearInterval(C.timer);
    encerrarVista();
    if (C.stream) C.stream.getTracks().forEach(t => t.stop());
    try { sessionStorage.removeItem(SS); } catch (e) { }
    try { if (C.lock) C.lock.release(); } catch (e) { }
    $('#cel-video').srcObject = null;
    estado(msg, '');
    ['#cel-trocar', '#cel-religar'].forEach(s => $(s).classList.add('oculto'));
  }

  $('#cel-trocar').addEventListener('click', async () => { C.frontal = !C.frontal; try { await ligarCamera(); sinal(); } catch (e) { estado(e.message, 'ruim'); } });
  $('#cel-religar').addEventListener('click', async () => { try { await ligarCamera(); sinal(); } catch (e) { estado(e.message, 'ruim'); } });
  $('#f-cel').addEventListener('submit', ev => { ev.preventDefault(); conectar($('#cel-in-cod').value); });

  if (!P.Cam.suportada()) { erro('Este navegador não permite usar a câmera. Use o Chrome (Android) ou o Safari (iPhone) atualizados.'); return; }
  const cod = new URLSearchParams(location.search).get('c');
  let salvo = null;
  try { salvo = JSON.parse(sessionStorage.getItem(SS) || 'null'); } catch (e) { }
  if (cod) conectar(cod);
  else if (salvo && salvo.token) { C.token = salvo.token; C.matricula = salvo.matricula; iniciarCamera(); }
  else mostrarCodigo();
})();
