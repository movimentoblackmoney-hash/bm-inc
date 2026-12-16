// Função serverless (Vercel): recebe o formulário do site e usa o Brevo para
// 1) salvar o contato na lista, 2) enviar a confirmação (modelo do Brevo) e 3) avisar o time.
// Variáveis de ambiente no projeto da Vercel:
//   BREVO_API_KEY      (obrigatória)  chave de API do Brevo
//   CONTACT_TO         (opcional)     quem recebe o aviso; padrão: contato@movimentoblackmoney.com.br
//   BREVO_LIST_ID      (opcional)     padrão: 104 (BM.inc | Site | Contatos)
//   BREVO_TEMPLATE_ID  (opcional)     padrão: 123 (BM.inc · Confirmação de contato)
const SITE = 'https://www.bminc.com.br';
const REMETENTE = { name: 'Black Money Inc.', email: 'contato@movimentoblackmoney.com.br' };
const INTENCOES = ['Contratar um projeto', 'Financiar uma frente', 'Acessar conteúdo', 'Falar sobre outro assunto'];
// o link do e-mail sai daqui, nunca do que o navegador mandar
const MATERIAIS = {
  'O Brasil do quase': '/estudos/o-brasil-do-quase.pdf',
  'Pesquisa Afroempreendedores Brasil': '/estudos/pesquisa-afroempreendedores-brasil.pdf',
};

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const texto = (v, max = 200) => String(v ?? '').trim().slice(0, max);
// o nome vai no e-mail de confirmação: só letras, para ninguém usar o campo para mandar link
const soNome = (v) => texto(v, 40).replace(/[^\p{L}\p{M}' -]/gu, '');

// freio simples contra envio repetido (vale por instância da função)
const envios = new Map();
const excedeu = (ip) => {
  const agora = Date.now();
  const recentes = (envios.get(ip) || []).filter((t) => agora - t < 10 * 60 * 1000);
  envios.set(ip, [...recentes, agora]);
  return recentes.length >= 5;
};

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
  const key = process.env.BREVO_API_KEY;
  if (!key) return res.status(503).json({ error: 'not_configured' });

  let body;
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  } catch {
    return res.status(400).json({ error: 'invalid_body' });
  }

  const email = texto(body.email, 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'invalid_email' });
  const intencao = INTENCOES.includes(body.intencao) ? body.intencao : 'Falar sobre outro assunto';
  const material = intencao === 'Acessar conteúdo' && Object.hasOwn(MATERIAIS, body.material) ? body.material : '';
  const nome = texto(body.nome, 120);
  const organizacao = texto(body.organizacao, 160);
  const assunto = texto(body.assunto, 2000);
  const pagina = texto(body.pagina, 120);

  if (excedeu(String(req.headers['x-forwarded-for'] || '').split(',')[0])) return res.status(429).json({ error: 'too_many_requests' });

  const brevo = async (rota, dados) => {
    try {
      const r = await fetch(`https://api.brevo.com/v3/${rota}`, {
        method: 'POST',
        headers: { 'api-key': key, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(dados),
      });
      if (!r.ok) console.error('brevo', rota, r.status, await r.text());
      return r.ok;
    } catch (erro) {
      console.error('brevo', rota, erro.message);
      return false;
    }
  };

  const [primeiro = '', ...resto] = nome.split(/\s+/);
  const linhas = Object.entries({ Nome: nome, 'E-mail': email, Organização: organizacao, 'Quer': intencao, Assunto: assunto, Material: material, Página: pagina })
    .filter(([, v]) => v)
    .map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;vertical-align:top"><strong>${esc(k)}</strong></td><td>${esc(v)}</td></tr>`)
    .join('');

  const [salvo, , avisado] = await Promise.all([
    brevo('contacts', {
      email,
      listIds: [Number(process.env.BREVO_LIST_ID || 104)],
      updateEnabled: true,
      attributes: {
        NOME: primeiro,
        SOBRENOME: resto.join(' '),
        ORGANIZACAO: organizacao,
        BMINC_INTENCAO: intencao,
        BMINC_ASSUNTO: assunto,
        BMINC_MATERIAL: material,
        BMINC_PAGINA: pagina,
        BMINC_DATA: new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }),
      },
    }),
    brevo('smtp/email', {
      to: [{ email }],
      templateId: Number(process.env.BREVO_TEMPLATE_ID || 123),
      params: {
        NOME: soNome(primeiro),
        // completa a frase "Recebemos sua mensagem sobre..."
        INTENCAO: intencao === 'Falar sobre outro assunto' ? 'outro assunto' : intencao.toLowerCase(),
        MATERIAL: material,
        MATERIAL_URL: material ? SITE + MATERIAIS[material] : '',
      },
    }),
    brevo('smtp/email', {
      sender: REMETENTE,
      to: [{ email: process.env.CONTACT_TO || REMETENTE.email }],
      replyTo: { email },
      subject: `Site BM.inc: ${intencao}`,
      htmlContent: `<p>Novo contato pelo site.</p><table>${linhas}</table>`,
    }),
  ]);

  // o lead está seguro se ficou na lista ou se o time foi avisado
  if (!salvo && !avisado) return res.status(502).json({ error: 'send_failed' });
  return res.status(200).json({ ok: true });
}
