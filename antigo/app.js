// Painel do Tempus Licenças: celular (iOS/Android) e PC, direto no GitHub. Sem servidor próprio.
// Lê e grava o dados.json do repositório PRIVADO de dados; o robô (GitHub Actions) valida, assina e publica.
// Este arquivo não tem segredo nenhum: o token fica só no aparelho (localStorage) e só vale para o repositório de dados.
import * as R from './regras.js'

const API = 'https://api.github.com'
const CFG_CHAVE = 'tempus-painel-cfg'
const FILTROS = ['Todos', 'Ativos', 'Vencendo', 'Vencidos', 'Suspensos']
const SELO = { Ativos: ['Ativo', 'ok'], Vencendo: ['Vencendo', 'alerta'], Vencidos: ['Vencido', 'erro'], Suspensos: ['Suspenso', 'erro'] }

const st = {
  cfg: lerCfg(),
  doc: null, sha: '', etag: '',
  status: null, statusEtag: '',
  tela: 'lista', id: '', filtro: 'Todos', busca: '',
  ocupado: false, erroCarga: '', ultimaCarga: 0, rapidoAte: 0,
  folha: null, // {tipo, ...}
  form: null,
}

const $app = document.getElementById('app')
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

function lerCfg() {
  try { return JSON.parse(localStorage.getItem(CFG_CHAVE) || 'null') } catch { return null }
}
function salvarCfg(cfg) {
  st.cfg = cfg
  if (cfg) localStorage.setItem(CFG_CHAVE, JSON.stringify(cfg))
  else localStorage.removeItem(CFG_CHAVE)
}

// ------------------------------------------------------------------ GitHub
class ErroGitHub extends Error {
  constructor(status, msg) { super(msg); this.status = status }
}

async function gh(caminho, { metodo = 'GET', corpo, etag } = {}) {
  const cab = {
    Authorization: `Bearer ${st.cfg.token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  }
  if (etag) cab['If-None-Match'] = etag
  if (corpo) cab['Content-Type'] = 'application/json'
  let r
  try {
    r = await fetch(API + caminho, { method: metodo, headers: cab, body: corpo ? JSON.stringify(corpo) : undefined, cache: 'no-store' })
  } catch {
    throw new ErroGitHub(0, 'Sem conexão com o GitHub. Confira a internet.')
  }
  if (r.status === 304) return { naoMudou: true }
  if (!r.ok) {
    const msg = {
      401: 'Token inválido ou vencido. Gere outro em Configurações.',
      403: 'O token não tem permissão (ou o limite de consultas do GitHub foi atingido).',
      404: 'Não encontrado. Confira o repositório e se o token tem acesso a ele.',
      409: 'Alterado em outro aparelho.',
      422: 'O GitHub recusou a gravação.',
    }[r.status] || `GitHub respondeu ${r.status}.`
    throw new ErroGitHub(r.status, msg)
  }
  return { json: await r.json(), etag: r.headers.get('ETag') || '' }
}

const arquivo = (nome) => `/repos/${st.cfg.repo}/contents/${nome}?ref=main`

async function carregar(forcar = false) {
  if (!st.cfg) return
  try {
    const r = await gh(arquivo('dados.json'), { etag: forcar ? '' : st.etag })
    if (!r.naoMudou) {
      const doc = JSON.parse(R.deBase64(r.json.content))
      if (doc.formato !== 'tempus-licencas-dados') throw new ErroGitHub(0, 'O dados.json não é do Tempus Licenças.')
      st.doc = doc
      st.sha = r.json.sha
      st.etag = r.etag
    }
    st.erroCarga = ''
    st.ultimaCarga = Date.now()
  } catch (e) {
    st.erroCarga = e.message
    // Token recusado sem dados na tela: vai direto para Configurações, para trocar o token.
    if ((e.status === 401 || e.status === 404) && !st.doc) st.tela = 'config'
  }
  try {
    const r = await gh(arquivo('status.json'), { etag: forcar ? '' : st.statusEtag })
    if (!r.naoMudou) {
      st.status = JSON.parse(R.deBase64(r.json.content))
      st.statusEtag = r.etag
    }
  } catch (e) {
    if (e.status === 404) st.status = null
  }
  if (!st.form && !st.folha) desenhar()
  else atualizarBarra()
}

// Grava uma alteração. Se outro aparelho gravou antes, recarrega e reaplica — mas só se o mesmo escritório (ou a
// mesma parte do arquivo) não foi mexido; senão avisa e não sobrescreve nada.
async function gravar(descricao, alvo, mudar) {
  if (st.ocupado) return false
  st.ocupado = true
  desenharOcupado(true)
  try {
    for (let tentativa = 0; tentativa < 4; tentativa++) {
      const antes = R.jsonOrdenado(alvo(st.doc) ?? null)
      const novo = structuredClone(st.doc)
      mudar(novo)
      novo.atualizado_em = R.agoraISO()
      novo.atualizado_por = st.cfg.aparelho
      try {
        const r = await gh(`/repos/${st.cfg.repo}/contents/dados.json`, {
          metodo: 'PUT',
          corpo: {
            message: `${descricao} (${st.cfg.aparelho})`,
            content: R.paraBase64(R.jsonOrdenado(novo) + '\n'),
            sha: st.sha,
            branch: 'main',
          },
        })
        st.doc = novo
        st.sha = r.json.content.sha
        st.etag = ''
        st.rapidoAte = Date.now() + 3 * 60 * 1000
        aviso('Salvo. O robô publica em cerca de 1 minuto.', 'ok')
        return true
      } catch (e) {
        if (e.status !== 409 && e.status !== 422) throw e
        await carregar(true)
        if (R.jsonOrdenado(alvo(st.doc) ?? null) !== antes) {
          aviso('Este escritório foi alterado em outro aparelho. Os dados foram atualizados: confira e repita.', 'erro')
          return false
        }
      }
    }
    aviso('Muitas alterações ao mesmo tempo. Tente de novo.', 'erro')
    return false
  } catch (e) {
    aviso(e.message, 'erro')
    return false
  } finally {
    st.ocupado = false
    desenharOcupado(false)
  }
}

// ------------------------------------------------------------------ dados
const escritorios = () => Object.values(st.doc?.escritorios || {})
const modulos = () => st.doc?.modulos || R.MODULOS_PADRAO
const nomeModulo = (m) => (modulos()[m] || m).split(' (')[0]

function modulosTexto(lista) {
  if ((lista || []).includes('*')) return 'Todos os módulos'
  return (lista || []).map(nomeModulo).join(', ') || 'Só a base'
}

// Situação da publicação (status.json que o robô grava).
function publicacao(e) {
  const s = st.status
  if (s?.erro_geral) return { texto: s.erro_geral, cor: 'erro' }
  const item = s?.escritorios?.[e.id]
  if (!item || item.atualizado_em !== e.atualizado_em) return { texto: st.doc.publicacao_ativa ? 'Publicando…' : 'Aguardando a conferência do robô…', cor: 'info', pendente: true }
  const quando = R.horaBR(item.quando)
  return {
    igual: { texto: 'Publicada e em dia', cor: 'ok' },
    publicado: { texto: `Publicada em ${quando}`, cor: 'ok' },
    mudaria: { texto: 'Simulação: seria publicada', cor: 'alerta' },
    pendente: { texto: item.detalhes, cor: 'alerta' },
    erro: { texto: item.detalhes, cor: 'erro' },
  }[item.estado] || { texto: item.estado, cor: 'info' }
}

// ------------------------------------------------------------------ telas
function desenhar() {
  if (!st.cfg) return telaConfig(true)
  if (st.tela === 'config') return telaConfig(false)
  if (!st.doc) {
    $app.innerHTML = casca('Tempus Licenças', `<div class="vazio">${st.erroCarga ? `<p class="erro-texto">${esc(st.erroCarga)}</p><button class="btn" data-a="recarregar">Tentar de novo</button> <button class="btn sec" data-a="config">Configurações</button>` : '<div class="girando"></div><p>Carregando…</p>'}</div>`)
    return
  }
  if (st.tela === 'detalhe' && st.doc.escritorios[st.id]) return telaDetalhe()
  if (st.tela === 'form') return telaForm()
  if (st.tela === 'precos') return telaPrecos()
  st.tela = 'lista'
  telaLista()
}

function casca(titulo, corpo, { voltar = false, direita = '' } = {}) {
  return `
  <header class="topo">
    <div class="topo-lado">${voltar ? '<button class="icone-btn" data-a="voltar" aria-label="Voltar">‹</button>' : '<img src="icone.svg" class="logo" alt="">'}</div>
    <h1>${esc(titulo)}</h1>
    <div class="topo-lado dir">${direita}</div>
  </header>
  ${barra()}
  <main>${corpo}</main>`
}

function barra() {
  const s = st.status
  let html = ''
  if (st.erroCarga && st.doc) html += `<div class="faixa erro">${esc(st.erroCarga)}</div>`
  if (s?.erro_geral) html += `<div class="faixa erro"><b>Robô:</b> ${esc(s.erro_geral)}</div>`
  if (st.doc && !st.doc.publicacao_ativa) {
    const r = s?.resumo || {}
    html += `<div class="faixa alerta"><b>Modo simulação:</b> nada é publicado ainda. ${s ? `Iguais ao publicado: ${r.igual || 0} · mudariam: ${r.mudaria || 0} · com erro: ${r.erro || 0}.` : 'Aguardando a primeira conferência do robô.'}
      <button class="link" data-a="ativar">Ativar publicação…</button></div>`
  }
  return `<div id="barra">${html}</div>`
}

function atualizarBarra() {
  const el = document.getElementById('barra')
  if (el) el.outerHTML = barra()
}

function selo(e) {
  const [t, c] = SELO[R.situacaoExibida(e)]
  return `<span class="selo ${c}">${t}</span>`
}

function telaLista() {
  const hoje = R.hojeISO()
  const todos = escritorios()
  const cont = Object.fromEntries(FILTROS.map((f) => [f, 0]))
  cont.Todos = todos.length
  for (const e of todos) cont[R.situacaoExibida(e, hoje)]++
  const busca = st.busca.trim().toLowerCase()
  const linhas = todos
    .filter((e) => st.filtro === 'Todos' || R.situacaoExibida(e, hoje) === st.filtro)
    .filter((e) => !busca || `${e.nome} ${e.documento} ${e.id} ${e.contato}`.toLowerCase().includes(busca))
    .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity: 'base' }))
  const itens = linhas.map((e) => {
    const dias = R.diasEntre(hoje, e.valida_ate)
    const pub = publicacao(e)
    return `<button class="item" data-a="abrir" data-id="${esc(e.id)}">
      <div class="item-l1"><span class="item-nome">${esc(e.nome)}</span>${selo(e)}</div>
      <div class="item-l2">até ${R.dataBR(e.valida_ate)} · ${dias >= 0 ? `${dias} dia(s)` : `vencida há ${-dias} dia(s)`}${R.mensalidade(e) != null ? ' · ' + R.reais(R.mensalidade(e)) : ''}</div>
      <div class="item-l3 ${pub.cor}">${pub.pendente ? '<span class="ponto"></span>' : ''}${esc(pub.texto)}</div>
    </button>`
  }).join('')
  $app.innerHTML = casca('Escritórios', `
    <div class="busca"><input type="search" id="busca" placeholder="Buscar nome, CNPJ ou código" value="${esc(st.busca)}" autocomplete="off"></div>
    <div class="filtros">${FILTROS.map((f) => `<button class="chip ${st.filtro === f ? 'on' : ''}" data-a="filtro" data-f="${f}">${f} <span>${cont[f]}</span></button>`).join('')}</div>
    <div class="lista">${itens || '<p class="vazio">Nenhum escritório.</p>'}</div>
    <div class="rodape">Atualizado ${new Date(st.ultimaCarga).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })} · ${esc(st.cfg.aparelho)}
      <br><button class="link" data-a="precos">Preços e Pix</button> · <button class="link" data-a="config">Configurações</button></div>
    <button class="fab" data-a="novo" aria-label="Novo escritório">+</button>`,
  { direita: '<button class="icone-btn" data-a="recarregar" aria-label="Atualizar">↻</button>' })
  const campo = document.getElementById('busca')
  campo.addEventListener('input', () => {
    st.busca = campo.value
    const pos = campo.selectionStart
    telaLista()
    const novo = document.getElementById('busca')
    novo.focus()
    novo.setSelectionRange(pos, pos)
  })
}

function telaDetalhe() {
  const e = st.doc.escritorios[st.id]
  const hoje = R.hojeISO()
  const dias = R.diasEntre(hoje, e.valida_ate)
  const pub = publicacao(e)
  const total = R.mensalidade(e)
  const suspenso = e.situacao !== 'ATIVA'
  const hist = [...(e.historico || [])].reverse().slice(0, 30).map((h) =>
    `<li><b>${esc(h.acao)}</b> ${esc(h.detalhes)}<span>${R.horaBR(h.quando)}${h.por ? ' · ' + esc(h.por) : ''}</span></li>`).join('')
  $app.innerHTML = casca(e.nome, `
    <section class="cartao destaque">
      <div class="linha-sel">${selo(e)}<span class="pub ${pub.cor}">${pub.pendente ? '<span class="ponto"></span>' : ''}${esc(pub.texto)}</span></div>
      <div class="grande">até ${R.dataBR(e.valida_ate)}</div>
      <div class="sub">${dias >= 0 ? `faltam ${dias} dia(s)` : `vencida há ${-dias} dia(s) (carência de ${e.carencia} dias)`}</div>
      ${suspenso ? `<div class="motivo">Motivo: ${esc(e.motivo)}</div>` : ''}
    </section>
    <section class="acoes">
      <button class="btn" data-a="renovar" data-m="1">+1 mês</button>
      <button class="btn sec" data-a="renovar-varios">+ meses…</button>
      ${suspenso ? '<button class="btn ok" data-a="reativar">Reativar</button>' : '<button class="btn perigo" data-a="suspender">Suspender</button>'}
    </section>
    <section class="cartao">
      <dl>
        <dt>Código de ativação</dt><dd><code>${esc(e.id)}</code> <button class="link" data-a="copiar" data-t="${esc(e.id)}">copiar</button></dd>
        ${e.documento ? `<dt>CNPJ/CPF</dt><dd>${esc(e.documento)}</dd>` : ''}
        ${e.contato || e.telefone ? `<dt>Contato</dt><dd>${esc([e.contato, e.telefone].filter(Boolean).join(' · '))}</dd>` : ''}
        ${e.email ? `<dt>E-mail</dt><dd>${esc(e.email)}</dd>` : ''}
        <dt>Módulos</dt><dd>${esc(modulosTexto(e.modulos))}</dd>
        <dt>Mensalidade</dt><dd>${total != null ? R.reais(total) + ` · vence dia ${e.vencimento_dia}` : 'Sem cobrança por Pix'}</dd>
        <dt>Servidores</dt><dd>${(e.servidores || []).length ? (e.servidores || []).map(esc).join('<br>') : 'Vale em qualquer servidor'}</dd>
        ${e.observacao ? `<dt>Observação</dt><dd>${esc(e.observacao)}</dd>` : ''}
      </dl>
    </section>
    <section class="acoes"><button class="btn sec" data-a="editar">Editar cadastro</button><button class="btn sec perigo-t" data-a="excluir">Excluir</button></section>
    <section class="cartao"><h2>Histórico</h2><ul class="hist">${hist || '<li>Sem registros.</li>'}</ul></section>`,
  { voltar: true })
}

function formDe(e) {
  const faixas = {}
  for (const [m, f] of Object.entries(e.faixas || {})) faixas[m] = String(typeof f === 'object' ? f.faixa : f)
  return {
    id: e.id || '', nome: e.nome || '', documento: e.documento || '', contato: e.contato || '', email: e.email || '',
    telefone: e.telefone || '', observacao: e.observacao || '', mensalidade: e.mensalidade || '',
    todos: (e.modulos || []).includes('*'), modulos: (e.modulos || []).filter((m) => m !== '*'),
    valida_ate: e.valida_ate || R.somarMeses(R.hojeISO(), 1), carencia: String(e.carencia ?? R.CARENCIA_PADRAO),
    vencimento_dia: String(e.vencimento_dia ?? R.VENCIMENTO_PADRAO), servidores: (e.servidores || []).join('\n'), faixas,
  }
}

function telaForm() {
  const f = st.form
  const atual = f.id ? st.doc.escritorios[f.id] || {} : {}
  const tabela = st.doc.tabela_precos || {}
  const blocosFaixa = Object.entries(tabela).map(([m, itens]) => {
    const antiga = (atual.faixas || {})[m]
    const opcoes = itens.map(([faixa, preco]) => `<option value="${faixa}" ${f.faixas[m] === String(faixa) ? 'selected' : ''}>até ${faixa} empresas · ${R.reais(R.centavos(preco))}/empresa = ${R.reais(R.centavos(preco) * faixa)}</option>`)
    if (antiga && typeof antiga === 'object' && !itens.some(([fx]) => String(fx) === String(antiga.faixa))) {
      opcoes.push(`<option value="${antiga.faixa}" ${f.faixas[m] === String(antiga.faixa) ? 'selected' : ''}>até ${antiga.faixa} empresas · R$ ${esc(antiga.preco)} (contratada antes)</option>`)
    }
    return `<label>Faixa de ${esc(nomeModulo(m))}<select data-faixa="${esc(m)}"><option value="">Sem faixa</option>${opcoes.join('')}</select></label>`
  }).join('')
  const mods = Object.entries(modulos()).map(([k, v]) =>
    `<label class="check"><input type="checkbox" data-mod="${esc(k)}" ${f.todos || f.modulos.includes(k) ? 'checked' : ''} ${f.todos ? 'disabled' : ''}> ${esc(v)}</label>`).join('')
  $app.innerHTML = casca(f.id ? 'Editar escritório' : 'Novo escritório', `
    <form id="form" class="form" autocomplete="off">
      <label>Nome do escritório *<input name="nome" required value="${esc(f.nome)}"></label>
      <label>CNPJ/CPF <small>prende a licença ao escritório</small><input name="documento" inputmode="numeric" value="${esc(f.documento)}"></label>
      <div class="duas"><label>Contato<input name="contato" value="${esc(f.contato)}"></label><label>Telefone<input name="telefone" type="tel" value="${esc(f.telefone)}"></label></div>
      <label>E-mail<input name="email" type="email" value="${esc(f.email)}"></label>
      <fieldset><legend>Módulos</legend><label class="check"><input type="checkbox" name="todos" ${f.todos ? 'checked' : ''}> <b>Todos os módulos</b></label>${mods}</fieldset>
      ${blocosFaixa ? `<fieldset><legend>Mensalidade por faixa</legend>${blocosFaixa}</fieldset>` : ''}
      <div class="duas"><label>Válida até *<input name="valida_ate" type="date" required value="${esc(f.valida_ate)}"></label><label>Carência (dias)<input name="carencia" type="number" inputmode="numeric" min="0" max="60" value="${esc(f.carencia)}"></label></div>
      <div class="duas"><label>Vencimento (dia)<input name="vencimento_dia" type="number" inputmode="numeric" min="1" max="28" value="${esc(f.vencimento_dia)}"></label><label>Mensalidade combinada<input name="mensalidade" inputmode="decimal" placeholder="opcional" value="${esc(f.mensalidade)}"></label></div>
      <label>Códigos dos servidores <small>um por linha; vazio = qualquer servidor</small><textarea name="servidores" rows="2" autocapitalize="characters">${esc(f.servidores)}</textarea></label>
      <label>Observação<textarea name="observacao" rows="2">${esc(f.observacao)}</textarea></label>
      <div id="erros-form"></div>
      <div class="acoes"><button class="btn" type="submit">${f.id ? 'Salvar e publicar' : 'Cadastrar e publicar'}</button><button class="btn sec" type="button" data-a="voltar">Cancelar</button></div>
    </form>`, { voltar: true })
  const form = document.getElementById('form')
  form.addEventListener('change', (ev) => {
    lerForm()
    if (ev.target.name === 'todos') telaForm()
  })
  form.addEventListener('submit', (ev) => { ev.preventDefault(); salvarForm() })
}

function lerForm() {
  const form = document.getElementById('form')
  if (!form) return
  const f = st.form
  for (const nome of ['nome', 'documento', 'contato', 'email', 'telefone', 'observacao', 'mensalidade', 'valida_ate', 'carencia', 'vencimento_dia', 'servidores']) {
    if (form.elements[nome]) f[nome] = form.elements[nome].value
  }
  f.todos = form.elements.todos.checked
  f.modulos = [...form.querySelectorAll('[data-mod]')].filter((c) => c.checked).map((c) => c.dataset.mod)
  for (const s of form.querySelectorAll('[data-faixa]')) f.faixas[s.dataset.faixa] = s.value
}

async function salvarForm() {
  lerForm()
  const f = st.form
  const novoCadastro = !f.id
  const id = f.id || R.novoId(st.doc.escritorios)
  const atual = st.doc.escritorios[id] || {}
  const tabela = st.doc.tabela_precos || {}
  const modulosSel = f.todos ? ['*'] : f.modulos
  const faixas = {}
  for (const [m, valor] of Object.entries(f.faixas)) {
    if (!valor || !(f.todos || modulosSel.includes(m))) continue
    const antiga = (atual.faixas || {})[m]
    if (antiga && typeof antiga === 'object' && String(antiga.faixa) === valor) { faixas[m] = antiga; continue }
    const item = (tabela[m] || []).find(([fx]) => String(fx) === valor)
    if (item) faixas[m] = { faixa: Number(valor), preco: String(item[1]) }
  }
  const agora = R.agoraISO()
  const e = {
    ...structuredClone(atual),
    id, nome: f.nome.trim(), documento: f.documento.trim(), contato: f.contato.trim(), email: f.email.trim(),
    telefone: f.telefone.trim(), observacao: f.observacao, mensalidade: f.mensalidade.trim(), modulos: modulosSel,
    faixas, valida_ate: f.valida_ate, carencia: Number(f.carencia), vencimento_dia: Number(f.vencimento_dia),
    servidores: R.codigosServidor(f.servidores), situacao: atual.situacao || 'ATIVA', motivo: atual.motivo || '',
    criado_em: atual.criado_em || agora, atualizado_em: agora,
  }
  const erros = R.validarEscritorio(e)
  if (erros.length) {
    document.getElementById('erros-form').innerHTML = `<div class="faixa erro">${erros.map(esc).join('<br>')}</div>`
    return
  }
  R.registrar(e, novoCadastro ? 'Cadastro' : 'Edição', `Válida até ${R.dataBR(e.valida_ate)}`, st.cfg.aparelho, agora)
  const ok = await gravar(`${novoCadastro ? 'Cadastro' : 'Edição'}: ${e.nome}`, (d) => d.escritorios[id], (d) => { d.escritorios[id] = e })
  if (ok) {
    st.form = null
    st.tela = 'detalhe'
    st.id = id
    desenhar()
  }
}

function operar(id, acao, detalhes, mudar) {
  const nome = st.doc.escritorios[id].nome
  return gravar(`${acao}: ${nome}`, (d) => d.escritorios[id], (d) => {
    const e = d.escritorios[id]
    mudar(e)
    e.atualizado_em = R.agoraISO()
    R.registrar(e, acao, detalhes(e), st.cfg.aparelho)
  }).then((ok) => { desenhar(); return ok })
}

function telaPrecos() {
  const pix = st.doc.pix || {}
  const tabela = st.doc.tabela_precos || {}
  const blocos = Object.entries(modulos()).map(([m, nome]) => {
    const itens = tabela[m] || []
    return `<section class="cartao"><h2>${esc(nome)}</h2>
      ${itens.length ? `<ul class="faixas">${itens.map(([fx, p]) => `<li>até ${fx} empresas · ${R.reais(R.centavos(p))}/empresa = <b>${R.reais(R.centavos(p) * fx)}</b> <button class="link perigo-t" data-a="faixa-excluir" data-m="${esc(m)}" data-fx="${fx}">remover</button></li>`).join('')}</ul>` : '<p class="sub">Sem faixas.</p>'}
      <div class="duas"><input placeholder="Faixa (empresas)" inputmode="numeric" data-nova-faixa="${esc(m)}"><input placeholder="Preço/empresa" inputmode="decimal" data-novo-preco="${esc(m)}"></div>
      <button class="btn sec" data-a="faixa-salvar" data-m="${esc(m)}">Salvar faixa</button></section>`
  }).join('')
  $app.innerHTML = casca('Preços e Pix', `
    <form id="pix" class="form cartao">
      <h2>Pix das mensalidades</h2>
      <label>Chave Pix<input name="chave" value="${esc(pix.chave)}"></label>
      <label>Recebedor<input name="recebedor" value="${esc(pix.recebedor)}"></label>
      <label>Cidade<input name="cidade" value="${esc(pix.cidade)}"></label>
      <p class="sub">Mudar o Pix republica a licença de todos os escritórios (vai assinada na licença).</p>
      <button class="btn" type="submit">Salvar Pix</button>
    </form>
    <p class="sub">Mudar o preço de uma faixa não muda quem já contratou: o preço fica gravado no escritório.</p>
    ${blocos}`, { voltar: true })
  document.getElementById('pix').addEventListener('submit', (ev) => {
    ev.preventDefault()
    const el = ev.target.elements
    const novo = { chave: el.chave.value.trim(), recebedor: el.recebedor.value.trim(), cidade: el.cidade.value.trim() }
    if (!novo.chave || !novo.recebedor || !novo.cidade) return aviso('Preencha chave, recebedor e cidade.', 'erro')
    gravar('Pix das mensalidades', (d) => d.pix, (d) => { d.pix = novo }).then(desenhar)
  })
}

function telaConfig(primeira) {
  const c = st.cfg || { repo: '', token: '', aparelho: '' }
  $app.innerHTML = casca(primeira ? 'Configurar este aparelho' : 'Configurações', `
    <form id="cfg" class="form cartao">
      ${primeira ? '<p>Faça isto uma vez em cada aparelho. Veja o passo a passo no guia que acompanha o painel.</p>' : ''}
      ${!primeira && st.erroCarga ? `<div class="faixa erro">${esc(st.erroCarga)}</div>` : ''}
      <label>Nome deste aparelho<input name="aparelho" required placeholder="ex.: iPhone do Saigom" value="${esc(c.aparelho)}"></label>
      <label>Repositório de dados<input name="repo" required placeholder="dono/tempus-licencas-dados" autocapitalize="off" autocorrect="off" spellcheck="false" value="${esc(c.repo)}"></label>
      <label>Token deste aparelho <small>${c.token ? 'deixe vazio para manter o atual' : 'fine-grained, só o repositório de dados'}</small><input name="token" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="github_pat_..."></label>
      <div id="erros-form"></div>
      <div class="acoes"><button class="btn" type="submit">${primeira ? 'Conectar' : 'Salvar'}</button>${primeira ? '' : '<button class="btn sec" type="button" data-a="voltar">Voltar</button>'}</div>
    </form>
    ${primeira ? '' : `<section class="cartao"><p class="sub">Perdeu este aparelho? Revogue o token dele no GitHub (Settings › Developer settings › Fine-grained tokens). Os outros aparelhos continuam funcionando.</p>
      <button class="btn sec perigo-t" data-a="sair">Desconectar este aparelho</button></section>`}`, { voltar: !primeira })
  document.getElementById('cfg').addEventListener('submit', async (ev) => {
    ev.preventDefault()
    const el = ev.target.elements
    const repo = el.repo.value.trim().replace(/^https:\/\/github\.com\//, '').replace(/\/+$/, '')
    const novo = { aparelho: el.aparelho.value.trim(), repo, token: el.token.value.trim() || c.token }
    const erro = (m) => { document.getElementById('erros-form').innerHTML = `<div class="faixa erro">${esc(m)}</div>` }
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return erro('Repositório no formato dono/nome.')
    if (!novo.token) return erro('Informe o token.')
    const anterior = st.cfg
    st.cfg = novo
    try {
      await gh(arquivo('dados.json'))
    } catch (e) {
      st.cfg = anterior
      return erro(e.message)
    }
    salvarCfg(novo)
    st.doc = null
    st.etag = ''
    st.statusEtag = ''
    st.tela = 'lista'
    desenhar()
    carregar(true)
  })
}

// ------------------------------------------------------------------ folhas (confirmações)
function abrirFolha(html) {
  const el = document.getElementById('folha')
  if (!el) return
  el.innerHTML = `<div class="fundo" data-a="fechar-folha"></div><div class="folha">${html}</div>`
  st.folha = true
}
function fecharFolha() {
  const el = document.getElementById('folha')
  if (el) el.innerHTML = ''
  st.folha = null
}

function aviso(texto, tipo = 'ok') {
  const el = document.getElementById('avisos')
  if (!el) return
  const div = document.createElement('div')
  div.className = `aviso ${tipo}`
  div.textContent = texto
  el.appendChild(div)
  setTimeout(() => div.remove(), tipo === 'erro' ? 7000 : 3500)
}

function desenharOcupado(sim) {
  document.body.classList.toggle('ocupado', sim)
}

// ------------------------------------------------------------------ ações
const acoes = {
  recarregar: () => { st.etag = ''; carregar(true) },
  config: () => { st.tela = 'config'; desenhar() },
  precos: () => { st.tela = 'precos'; desenhar() },
  voltar: () => {
    const voltaAoDetalhe = st.tela === 'form' && st.form?.id && st.doc.escritorios[st.form.id]
    st.form = null
    st.tela = voltaAoDetalhe ? 'detalhe' : 'lista'
    desenhar()
    if (!st.doc) carregar(true)
  },
  filtro: (el) => { st.filtro = el.dataset.f; desenhar() },
  abrir: (el) => { st.id = el.dataset.id; st.tela = 'detalhe'; desenhar(); window.scrollTo(0, 0) },
  novo: () => { st.form = formDe({}); st.tela = 'form'; desenhar(); window.scrollTo(0, 0) },
  editar: () => { st.form = formDe(st.doc.escritorios[st.id]); st.tela = 'form'; desenhar(); window.scrollTo(0, 0) },
  renovar: (el) => {
    const meses = Number(el.dataset.m || 1)
    operar(st.id, 'Renovação', () => `+${meses} mês(es)`, (e) => R.renovar(e, meses))
  },
  'renovar-varios': () => abrirFolha(`<h2>Renovar por quantos meses?</h2>
    <div class="acoes grade">${[2, 3, 6, 12].map((m) => `<button class="btn sec" data-a="renovar-ok" data-m="${m}">+${m} meses</button>`).join('')}</div>
    <button class="btn sec" data-a="fechar-folha">Cancelar</button>`),
  'renovar-ok': (el) => { fecharFolha(); acoes.renovar(el) },
  suspender: () => abrirFolha(`<h2>Suspender ${esc(st.doc.escritorios[st.id].nome)}?</h2>
    <p class="sub">O Tempus do escritório bloqueia na próxima consulta (ao abrir ou em até 12 horas).</p>
    <label class="form">Motivo (aparece para o escritório)<input id="motivo" value="Mensalidade em atraso. Fale com o fornecedor."></label>
    <div class="acoes"><button class="btn perigo" data-a="suspender-ok">Suspender</button><button class="btn sec" data-a="fechar-folha">Cancelar</button></div>`),
  'suspender-ok': () => {
    const motivo = document.getElementById('motivo').value
    fecharFolha()
    operar(st.id, 'Suspensão', (e) => e.motivo, (e) => R.suspender(e, motivo))
  },
  reativar: () => operar(st.id, 'Reativação', () => '', (e) => R.reativar(e)),
  excluir: () => abrirFolha(`<h2>Excluir ${esc(st.doc.escritorios[st.id].nome)}?</h2>
    <p class="sub">Sai da lista. A licença publicada NÃO é apagada (continua valendo até a validade). Para bloquear, use Suspender.</p>
    <div class="acoes"><button class="btn perigo" data-a="excluir-ok">Excluir</button><button class="btn sec" data-a="fechar-folha">Cancelar</button></div>`),
  'excluir-ok': async () => {
    fecharFolha()
    const id = st.id
    const ok = await gravar(`Exclusão: ${st.doc.escritorios[id].nome}`, (d) => d.escritorios[id], (d) => { delete d.escritorios[id] })
    if (ok) { st.tela = 'lista'; desenhar() }
  },
  ativar: () => {
    const r = st.status?.resumo || {}
    abrirFolha(`<h2>Ativar a publicação pela nuvem?</h2>
      <p>A partir daqui, o robô do GitHub passa a publicar as licenças (só as que mudarem).</p>
      <p class="sub">Última conferência: ${r.igual || 0} iguais ao publicado, ${r.mudaria || 0} mudariam, ${r.erro || 0} com erro. O ideal é estar tudo igual antes de ativar. Depois disso, edite só pelo painel (não pelo app antigo do PC).</p>
      <div class="acoes"><button class="btn" data-a="ativar-ok">Ativar</button><button class="btn sec" data-a="fechar-folha">Cancelar</button></div>`)
  },
  'ativar-ok': () => { fecharFolha(); gravar('Publicação pela nuvem ativada', (d) => d.publicacao_ativa, (d) => { d.publicacao_ativa = true }).then(desenhar) },
  'fechar-folha': fecharFolha,
  copiar: async (el) => {
    try { await navigator.clipboard.writeText(el.dataset.t); aviso('Copiado.') } catch { aviso('Não deu para copiar.', 'erro') }
  },
  'faixa-salvar': (el) => {
    const m = el.dataset.m
    const fx = parseInt(document.querySelector(`[data-nova-faixa="${m}"]`).value, 10)
    const preco = R.centavos(document.querySelector(`[data-novo-preco="${m}"]`).value)
    if (!(fx > 0) || !(preco > 0)) return aviso('Informe a faixa e o preço por empresa.', 'erro')
    const precoTxt = (preco / 100).toFixed(2)
    gravar(`Faixa ${fx} de ${m}`, (d) => d.tabela_precos?.[m], (d) => {
      d.tabela_precos = d.tabela_precos || {}
      d.tabela_precos[m] = [...(d.tabela_precos[m] || []).filter(([f]) => f !== fx), [fx, precoTxt]].sort((a, b) => a[0] - b[0])
    }).then(desenhar)
  },
  'faixa-excluir': (el) => {
    const m = el.dataset.m
    const fx = Number(el.dataset.fx)
    gravar(`Remover faixa ${fx} de ${m}`, (d) => d.tabela_precos?.[m], (d) => {
      d.tabela_precos[m] = d.tabela_precos[m].filter(([f]) => f !== fx)
      if (!d.tabela_precos[m].length) delete d.tabela_precos[m]
    }).then(desenhar)
  },
  sair: () => { salvarCfg(null); st.doc = null; desenhar() },
}

document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-a]')
  if (!el || st.ocupado) return
  const f = acoes[el.dataset.a]
  if (f) { ev.preventDefault(); f(el) }
})

// ------------------------------------------------------------------ manter atualizado
// Consulta o GitHub a cada 30 s (a cada 5 s logo depois de salvar, para ver a publicação) e ao voltar para o app.
// Consultas sem mudança (304) não contam no limite do GitHub.
setInterval(() => {
  if (document.hidden || !st.cfg || st.ocupado) return
  const intervalo = Date.now() < st.rapidoAte ? 5000 : 30000
  if (Date.now() - st.ultimaCarga >= intervalo - 500) carregar()
}, 5000)
document.addEventListener('visibilitychange', () => { if (!document.hidden) carregar() })
window.addEventListener('online', () => carregar())

function verEndereco() {
  if (location.hash === '#reconfigurar' && st.cfg) { st.tela = 'config'; history.replaceState(null, '', location.pathname); desenhar() }
}
window.addEventListener('hashchange', verEndereco)
verEndereco()
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {})
desenhar()
carregar(true)
