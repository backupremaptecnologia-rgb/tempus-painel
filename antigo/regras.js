// Regras puras do painel (sem tela, testáveis no Node). Espelham licencas_dados.py; quem decide de verdade é o
// robô (Python), que valida tudo de novo antes de assinar.

export const ALFABETO = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
export const ID_RE = /^TMP-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/
export const SRV_RE = /^SRV-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/
export const AVISO_ANTECEDENCIA = 7
export const CARENCIA_PADRAO = 5
export const VENCIMENTO_PADRAO = 10
export const HISTORICO_MAX = 50
export const MODULOS_PADRAO = {
  download_nfse: 'NFS-e (download, painel e DANFSe)',
  conciliacao: 'TCFA IBAMA',
  destda: 'DESTDA',
  icms: 'Cálculo de ICMS (RA / DA / DAST)',
  consulta_empresas: 'Consulta Empresas',
  rpa: 'RPA',
}

export function novoId(existentes = {}, aleatorio = (n) => crypto.getRandomValues(new Uint32Array(n))) {
  for (;;) {
    const n = aleatorio(12)
    let s = ''
    for (let i = 0; i < 12; i++) s += ALFABETO[n[i] % ALFABETO.length] + (i % 4 === 3 && i < 11 ? '-' : '')
    const id = 'TMP-' + s
    if (!existentes[id]) return id
  }
}

const dois = (n) => String(n).padStart(2, '0')

export function hojeISO(agora = new Date()) {
  return `${agora.getFullYear()}-${dois(agora.getMonth() + 1)}-${dois(agora.getDate())}`
}

export function agoraISO(agora = new Date()) {
  return `${hojeISO(agora)}T${dois(agora.getHours())}:${dois(agora.getMinutes())}:${dois(agora.getSeconds())}`
}

function partes(iso) {
  const [a, m, d] = String(iso).slice(0, 10).split('-').map(Number)
  return [a, m, d]
}

export function somarMeses(iso, meses) {
  const [a, m, d] = partes(iso)
  const total = m - 1 + meses
  const ano = a + Math.floor(total / 12)
  const mes = ((total % 12) + 12) % 12
  const ultimo = new Date(Date.UTC(ano, mes + 1, 0)).getUTCDate()
  return `${ano}-${dois(mes + 1)}-${dois(Math.min(d, ultimo))}`
}

export function diasEntre(deISO, ateISO) {
  const [a1, m1, d1] = partes(deISO)
  const [a2, m2, d2] = partes(ateISO)
  return Math.round((Date.UTC(a2, m2 - 1, d2) - Date.UTC(a1, m1 - 1, d1)) / 86400000)
}

export function dataBR(iso) {
  if (!iso) return ''
  const [a, m, d] = partes(iso)
  return `${dois(d)}/${dois(m)}/${a}`
}

export function horaBR(iso) {
  if (!iso) return ''
  return `${dataBR(iso)} ${String(iso).slice(11, 16)}`.trim()
}

export function situacaoExibida(e, hoje = hojeISO()) {
  if (e.situacao !== 'ATIVA') return 'Suspensos'
  const dias = diasEntre(hoje, e.valida_ate)
  if (dias < 0) return 'Vencidos'
  if (dias <= AVISO_ANTECEDENCIA) return 'Vencendo'
  return 'Ativos'
}

// ---------------------------------------------------------------- dinheiro (em centavos, sem erro de vírgula)
export function centavos(texto) {
  let t = String(texto ?? '').replace(/R\$/g, '').trim()
  if (!t) return null
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.')
  if (!/^\d+(\.\d+)?$/.test(t)) return null
  return Math.round(Number(t) * 100)
}

export function reais(c) {
  if (c == null) return ''
  const s = (c / 100).toFixed(2).split('.')
  return 'R$ ' + s[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + s[1]
}

export function mensalidade(e) {
  const manual = centavos(e.mensalidade)
  if (manual != null) return manual
  const faixas = Object.entries(e.faixas || {})
  if (!faixas.length) return null
  let soma = 0
  for (const [, f] of faixas) {
    const faixa = typeof f === 'object' ? f.faixa : f
    const preco = typeof f === 'object' ? centavos(f.preco) : null
    if (preco == null) return null
    soma += preco * Number(faixa)
  }
  return soma
}

export function codigosServidor(texto) {
  const lista = Array.isArray(texto) ? texto.join('\n') : String(texto || '')
  return [...new Set(lista.toUpperCase().split(/[\s,;]+/).filter(Boolean))]
}

export function validarEscritorio(e) {
  const erros = []
  if (!String(e.nome || '').trim()) erros.push('Informe o nome do escritório.')
  if (!ID_RE.test(e.id || '')) erros.push('Código do escritório inválido.')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.valida_ate || '')) erros.push('Informe a validade.')
  const venc = Number(e.vencimento_dia)
  if (!Number.isInteger(venc) || venc < 1 || venc > 28) erros.push('Dia de vencimento: de 1 a 28.')
  const car = Number(e.carencia)
  if (!Number.isInteger(car) || car < 0 || car > 60) erros.push('Carência: de 0 a 60 dias.')
  for (const s of e.servidores || []) if (!SRV_RE.test(s)) erros.push(`Código de servidor inválido: ${s} (formato SRV-XXXX-XXXX-XXXX).`)
  if (e.mensalidade && centavos(e.mensalidade) == null) erros.push('Mensalidade combinada inválida (ex.: 1.245,00).')
  return erros
}

export function registrar(e, acao, detalhes, por, quando = agoraISO()) {
  e.historico = [...(e.historico || []), { quando, acao, detalhes: detalhes || '', por: por || '' }].slice(-HISTORICO_MAX)
}

// Operações rápidas (mesma regra do app do PC, acoes/escritorios.py).
export function renovar(e, meses, hoje = hojeISO()) {
  const base = e.valida_ate > hoje ? e.valida_ate : hoje
  e.valida_ate = somarMeses(base, meses)
  e.situacao = 'ATIVA'
  e.motivo = ''
}

export function suspender(e, motivo) {
  e.situacao = 'SUSPENSA'
  e.motivo = String(motivo || '').trim() || 'Mensalidade em atraso. Fale com o fornecedor.'
}

export function reativar(e) {
  e.situacao = 'ATIVA'
  e.motivo = ''
}

// ---------------------------------------------------------------- base64 com acentos (API do GitHub)
export function paraBase64(texto) {
  const bytes = new TextEncoder().encode(texto)
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

export function deBase64(b64) {
  const bin = atob(String(b64 || '').replace(/\s/g, ''))
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
  return new TextDecoder('utf-8').decode(bytes)
}

// Igual ao json.dumps(indent=1, sort_keys=True) do Python: o diff no GitHub fica limpo.
export function jsonOrdenado(v, nivel = 0) {
  const pad = ' '.repeat(nivel + 1)
  const fim = ' '.repeat(nivel)
  if (Array.isArray(v)) {
    if (!v.length) return '[]'
    return '[\n' + v.map((x) => pad + jsonOrdenado(x, nivel + 1)).join(',\n') + '\n' + fim + ']'
  }
  if (v && typeof v === 'object') {
    const chaves = Object.keys(v).sort()
    if (!chaves.length) return '{}'
    return '{\n' + chaves.map((k) => pad + JSON.stringify(k) + ': ' + jsonOrdenado(v[k], nivel + 1)).join(',\n') + '\n' + fim + '}'
  }
  return JSON.stringify(v)
}
