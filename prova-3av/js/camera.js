/**
 * Câmera e microfone do aluno: exigência para iniciar e visualização/escuta ao vivo pelo professor.
 * Nada é gravado nem fotografado. O vídeo vai direto do navegador do aluno para o do professor (WebRTC);
 * o Apps Script só repassa a "combinação" da conexão (SDP), que fica no cache por poucos minutos.
 */
(function () {
  'use strict';
  const P = window.P;
  const cfg = window.PROVA_CONFIG || {};
  const ICE = Array.isArray(cfg.ICE_SERVERS) && cfg.ICE_SERVERS.length ? cfg.ICE_SERVERS : [{ urls: 'stun:stun.l.google.com:19302' }];

  function suportada() { return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.RTCPeerConnection); }

  function mensagemErro(e) {
    const n = (e && e.name) || '';
    if (!window.isSecureContext) return 'A câmera só funciona em página segura (https). Avise o professor.';
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'A permissão da câmera foi negada. Clique no ícone de câmera ou de cadeado na barra de endereço, permita a câmera para este site e tente de novo.';
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'Nenhuma câmera foi encontrada neste computador. Se você não tem câmera, fale com o professor.';
    if (n === 'NotReadableError' || n === 'AbortError') return 'A câmera está em uso por outro programa (videochamada, por exemplo). Feche esse programa e tente de novo.';
    return 'Não foi possível ligar a câmera (' + (n || (e && e.message) || 'erro') + ').';
  }

  /** Câmeras virtuais (programas que injetam vídeo no lugar da câmera real). */
  const VIRTUAL = /\b(obs|virtual|manycam|snap ?camera|xsplit|splitcam|droidcam|epoccam|iriun|camo|mmhmm|vcam|v4l2loopback|dummy|nvidia broadcast|chromacam|youcam|e2esoft|altercam|webcamoid|camtwist|sparkocam|prism)\b/i;
  const ehVirtual = nome => VIRTUAL.test(String(nome || ''));

  /**
   * Liga câmera + microfone. o = { camId, micId, facingMode }.
   * Se o microfone falhar (não existe, ocupado ou bloqueado), liga só a câmera: o stream volta sem trilha de áudio.
   */
  async function ligar(o) {
    o = o || {};
    if (!suportada()) throw new Error('Este navegador não permite usar a câmera. Use uma versão recente do Chrome, Edge ou Firefox.');
    const video = Object.assign({ width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 15, max: 20 } },
      o.camId ? { deviceId: { exact: o.camId } } : (o.facingMode ? { facingMode: o.facingMode } : {}));
    const audio = Object.assign({ echoCancellation: true, noiseSuppression: true, autoGainControl: true }, o.micId ? { deviceId: { exact: o.micId } } : {});
    const gum = c => navigator.mediaDevices.getUserMedia(c);
    try { return await gum({ video, audio }); }
    catch (e) {
      try { return await gum({ video, audio: false }); }
      catch (e2) {
        if (o.camId && (e2.name === 'OverconstrainedError' || e2.name === 'NotFoundError')) return ligar(Object.assign({}, o, { camId: null }));
        throw new Error(mensagemErro(e2));
      }
    }
  }

  /** Lista câmeras e microfones (os nomes só aparecem depois que a permissão foi dada). */
  async function listar() {
    let d = [];
    try { d = await navigator.mediaDevices.enumerateDevices(); } catch (e) { }
    const nomeado = (x, i, pre) => x.label || (pre + ' ' + (i + 1));
    const cams = d.filter(x => x.kind === 'videoinput').map((x, i) => ({ id: x.deviceId, nome: nomeado(x, i, 'Câmera'), virtual: ehVirtual(x.label) }));
    const mics = d.filter(x => x.kind === 'audioinput' && x.deviceId !== 'communications').map((x, i) => ({ id: x.deviceId, nome: nomeado(x, i, 'Microfone') }));
    return { cams, mics };
  }

  /** Barra de nível do microfone (para o aluno confirmar que o som está chegando). Retorna a função que para. */
  function medidor(stream, barra) {
    const t = stream && stream.getAudioTracks()[0];
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!t || !AC || !barra) return () => { };
    let ctx, raf, parado = false;
    try {
      ctx = new AC();
      const an = ctx.createAnalyser(); an.fftSize = 512;
      ctx.createMediaStreamSource(new MediaStream([t])).connect(an);
      const buf = new Uint8Array(an.fftSize);
      const passo = () => {
        if (parado) return;
        an.getByteTimeDomainData(buf);
        let pico = 0; for (let i = 0; i < buf.length; i++) pico = Math.max(pico, Math.abs(buf[i] - 128));
        barra.style.width = Math.min(100, Math.round(pico / 128 * 220)) + '%';
        raf = requestAnimationFrame(passo);
      };
      if (ctx.state === 'suspended') ctx.resume().catch(() => { });
      passo();
    } catch (e) { return () => { }; }
    return () => { parado = true; cancelAnimationFrame(raf); try { ctx.close(); } catch (e) { } barra.style.width = '0'; };
  }

  /** Espera a coleta de candidatos ICE (sem trickle: a oferta/resposta vai completa numa só mensagem). */
  function esperarIce(pc, max) {
    if (pc.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise(res => {
      const fim = () => { pc.removeEventListener('icegatheringstatechange', ver); clearTimeout(t); res(); };
      const ver = () => { if (pc.iceGatheringState === 'complete') fim(); };
      const t = setTimeout(fim, max || 3500);
      pc.addEventListener('icegatheringstatechange', ver);
    });
  }

  /** Professor: cria a oferta (só recebe vídeo e áudio). */
  async function criarOferta() {
    const pc = new RTCPeerConnection({ iceServers: ICE });
    pc.addTransceiver('video', { direction: 'recvonly' });
    pc.addTransceiver('audio', { direction: 'recvonly' });
    await pc.setLocalDescription(await pc.createOffer());
    await esperarIce(pc);
    return { pc, sdp: pc.localDescription.sdp };
  }

  /** Aluno: responde à oferta enviando o vídeo da câmera e o som do microfone (se houver). */
  async function responder(stream, sdpOferta) {
    const pc = new RTCPeerConnection({ iceServers: ICE });
    stream.getTracks().filter(t => t.readyState === 'live').forEach(t => pc.addTrack(t, stream));
    await pc.setRemoteDescription({ type: 'offer', sdp: sdpOferta });
    await pc.setLocalDescription(await pc.createAnswer());
    await esperarIce(pc);
    return { pc, sdp: pc.localDescription.sdp };
  }

  /** Troca as trilhas de uma transmissão em andamento (ao mudar de câmera ou de microfone). */
  function trocarTrilhas(pc, stream) {
    if (!pc || !stream) return;
    pc.getSenders().forEach(snd => {
      const tipo = snd.track ? snd.track.kind : null;
      if (!tipo) return;
      const nova = tipo === 'video' ? stream.getVideoTracks()[0] : stream.getAudioTracks()[0];
      if (nova) snd.replaceTrack(nova).catch(() => { });
    });
  }

  P.Cam = { suportada, ligar, listar, ehVirtual, medidor, criarOferta, responder, trocarTrilhas, mensagemErro };
})();
