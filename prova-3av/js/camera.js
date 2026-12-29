/**
 * Câmera do aluno: exigência para iniciar e visualização ao vivo pelo professor.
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

  async function ligar() {
    if (!suportada()) throw new Error('Este navegador não permite usar a câmera. Use uma versão recente do Chrome, Edge ou Firefox.');
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: false, video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 15, max: 20 } } });
    } catch (e) { throw new Error(mensagemErro(e)); }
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

  /** Professor: cria a oferta (só recebe vídeo). */
  async function criarOferta() {
    const pc = new RTCPeerConnection({ iceServers: ICE });
    pc.addTransceiver('video', { direction: 'recvonly' });
    await pc.setLocalDescription(await pc.createOffer());
    await esperarIce(pc);
    return { pc, sdp: pc.localDescription.sdp };
  }

  /** Aluno: responde à oferta enviando o vídeo da câmera. */
  async function responder(stream, sdpOferta) {
    const pc = new RTCPeerConnection({ iceServers: ICE });
    stream.getVideoTracks().forEach(t => pc.addTrack(t, stream));
    await pc.setRemoteDescription({ type: 'offer', sdp: sdpOferta });
    await pc.setLocalDescription(await pc.createAnswer());
    await esperarIce(pc);
    return { pc, sdp: pc.localDescription.sdp };
  }

  P.Cam = { suportada, ligar, criarOferta, responder, mensagemErro };
})();
