/**
 * CONFIGURAÇÃO DO FRONTEND
 */
window.PROVA_CONFIG = {
  // URL do App da Web do Google Apps Script (termina em /exec)
  API_URL:
    'https://script.google.com/macros/s/AKfycbzpQkEId9M2pGUtAm2D8f_zP_qa3ie4yHL7TXlHhrgxMXNZY28uAxQY4fwqoyBTPoD9jg/exec',

  // Opcional: PDFs fixos hospedados junto com as páginas (pasta material/).
  // O normal é o professor enviar os slides pelo painel; eles ficam no Google Drive.
  MATERIAL_PDFS: [],

  // Servidores usados para o professor ver a câmera do aluno ao vivo (WebRTC).
  // O STUN do Google resolve a maioria das redes. Se a visualização não conectar na rede da
  // universidade, acrescente um servidor TURN, por exemplo:
  // { urls: 'turn:turn.exemplo.com:3478', username: 'usuario', credential: 'senha' }
  ICE_SERVERS: [{ urls: 'stun:stun.l.google.com:19302' }],
};
