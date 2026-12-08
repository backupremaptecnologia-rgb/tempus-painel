// node --test painel/regras.test.mjs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import * as R from './regras.js'

test('somarMeses igual ao Python', () => {
  assert.equal(R.somarMeses('2026-01-31', 1), '2026-02-28')
  assert.equal(R.somarMeses('2026-11-15', 3), '2027-02-15')
  assert.equal(R.somarMeses('2024-01-31', 1), '2024-02-29')
  assert.equal(R.somarMeses('2026-12-10', 12), '2027-12-10')
})

test('situação exibida', () => {
  const hoje = '2026-12-07'
  assert.equal(R.situacaoExibida({ situacao: 'SUSPENSA', valida_ate: '2030-01-01' }, hoje), 'Suspensos')
  assert.equal(R.situacaoExibida({ situacao: 'ATIVA', valida_ate: '2026-12-06' }, hoje), 'Vencidos')
  assert.equal(R.situacaoExibida({ situacao: 'ATIVA', valida_ate: '2026-12-14' }, hoje), 'Vencendo')
  assert.equal(R.situacaoExibida({ situacao: 'ATIVA', valida_ate: '2026-12-15' }, hoje), 'Ativos')
})

test('renovar a partir de hoje quando já venceu; da validade quando não', () => {
  const e = { situacao: 'SUSPENSA', motivo: 'x', valida_ate: '2026-10-01' }
  R.renovar(e, 1, '2026-12-07')
  assert.deepEqual(e, { situacao: 'ATIVA', motivo: '', valida_ate: '2027-01-07' })
  const f = { situacao: 'ATIVA', motivo: '', valida_ate: '2027-03-10' }
  R.renovar(f, 2, '2026-12-07')
  assert.equal(f.valida_ate, '2027-05-10')
})

test('novoId no formato e sem repetir', () => {
  const id = R.novoId({})
  assert.match(id, R.ID_RE)
  let n = 0
  const fixo = () => (n++ === 0 ? new Uint32Array(12) : Uint32Array.from({ length: 12 }, (_, i) => i + 1))
  assert.notEqual(R.novoId({ 'TMP-2222-2222-2222': {} }, fixo), 'TMP-2222-2222-2222')
})

test('dinheiro e mensalidade', () => {
  assert.equal(R.centavos('1.245,00'), 124500)
  assert.equal(R.centavos('24.90'), 2490)
  assert.equal(R.centavos('abc'), null)
  assert.equal(R.reais(124500), 'R$ 1.245,00')
  assert.equal(R.mensalidade({ faixas: { rpa: { faixa: 50, preco: '24.90' } } }), 124500)
  assert.equal(R.mensalidade({ faixas: { rpa: { faixa: 50, preco: '24.90' } }, mensalidade: '1.000,00' }), 100000)
  assert.equal(R.mensalidade({ faixas: {} }), null)
})

test('validação', () => {
  const ok = { id: 'TMP-2345-6789-ABCD', nome: 'X', valida_ate: '2027-01-01', vencimento_dia: 10, carencia: 5, servidores: ['SRV-2345-6789-ABCD'] }
  assert.deepEqual(R.validarEscritorio(ok), [])
  assert.equal(R.validarEscritorio({ ...ok, servidores: ['SRV-ERRADO'] }).length, 1)
  assert.equal(R.validarEscritorio({ ...ok, vencimento_dia: 31 }).length, 1)
  assert.equal(R.validarEscritorio({ ...ok, nome: ' ' }).length, 1)
})

test('base64 com acentos ida e volta', () => {
  const t = 'Escritório São João — ç'
  assert.equal(R.deBase64(R.paraBase64(t)), t)
  assert.equal(R.paraBase64(t), Buffer.from(t, 'utf8').toString('base64'))
})

test('JSON igual ao do Python (diff limpo no GitHub)', () => {
  const doc = { b: [1, { z: 'ç', a: [] }], a: { x: true, y: null, w: {} }, n: 'São' }
  const pyExe = process.platform === 'win32' ? 'python' : 'python3'
  const py = execFileSync(pyExe, ['-c', 'import json,sys; print(json.dumps(json.loads(sys.stdin.read()), ensure_ascii=False, indent=1, sort_keys=True))'],
    { input: JSON.stringify(doc) }).toString().trimEnd()
  assert.equal(R.jsonOrdenado(doc), py)
})
