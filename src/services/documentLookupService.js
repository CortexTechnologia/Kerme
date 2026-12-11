'use strict';

const { AppError } = require('../lib/errors');

const DEFAULT_TIMEOUT_MS = 8000;
const CNPJ_WS_BASE_URL = 'https://publica.cnpj.ws/cnpj';
const CNPJ_CACHE_TTL_MS = 10 * 60 * 1000; // 10 min (protege limite público de 3 req/min da CNPJ.ws)
const CNPJ_CACHE_MAX_ENTRIES = 200;

const cnpjCache = new Map();

function getCachedCnpj(cnpj) {
  const entry = cnpjCache.get(cnpj);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cnpjCache.delete(cnpj);
    return null;
  }
  return entry.value;
}

function setCachedCnpj(cnpj, value) {
  if (cnpjCache.size >= CNPJ_CACHE_MAX_ENTRIES) {
    const oldestKey = cnpjCache.keys().next().value;
    if (oldestKey) cnpjCache.delete(oldestKey);
  }
  cnpjCache.set(cnpj, {
    value,
    expiresAt: Date.now() + CNPJ_CACHE_TTL_MS,
  });
}

function clearCnpjCache() {
  cnpjCache.clear();
}

function digitsOnly(value) {
  return String(value || '').replace(/\D/g, '');
}

/**
 * Validação matemática oficial dos dígitos verificadores do CNPJ.
 */
function isValidCnpj(raw) {
  const cnpj = digitsOnly(raw);
  if (cnpj.length !== 14) return false;
  if (/^(\d)\1{13}$/.test(cnpj)) return false;

  const calcDigit = (base, weights) => {
    let sum = 0;
    for (let i = 0; i < weights.length; i += 1) {
      sum += Number(base[i]) * weights[i];
    }
    const mod = sum % 11;
    return mod < 2 ? 0 : 11 - mod;
  };

  const d1 = calcDigit(cnpj.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const d2 = calcDigit(cnpj.slice(0, 13), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);

  return Number(cnpj[12]) === d1 && Number(cnpj[13]) === d2;
}

/**
 * Validação matemática oficial dos dígitos verificadores do CPF.
 */
function isValidCpf(raw) {
  const cpf = digitsOnly(raw);
  if (cpf.length !== 11) return false;
  if (/^(\d)\1{10}$/.test(cpf)) return false;

  const calcDigit = (slice, factorStart) => {
    let sum = 0;
    for (let i = 0; i < slice.length; i += 1) {
      sum += Number(slice[i]) * (factorStart - i);
    }
    const mod = (sum * 10) % 11;
    return mod === 10 ? 0 : mod;
  };

  const d1 = calcDigit(cpf.slice(0, 9), 10);
  const d2 = calcDigit(cpf.slice(0, 10), 11);

  return Number(cpf[9]) === d1 && Number(cpf[10]) === d2;
}

async function fetchWithTimeout(url, { fetchImpl = global.fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
  } catch (err) {
    if (err && (err.name === 'AbortError' || String(err.message).toLowerCase().includes('abort'))) {
      throw new AppError(
        'Tempo limite excedido ao consultar serviço externo de cadastro. Tente novamente ou preencha os dados manualmente.',
        504,
        'LOOKUP_TIMEOUT'
      );
    }
    throw new AppError(
      'Falha de conexão ao consultar serviço externo de cadastro.',
      502,
      'LOOKUP_NETWORK_ERROR'
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Valida formato estrito do input bruto antes da normalização (evita SSRF, path traversal e caracteres de controle).
 */
function assertStrictDocumentInput(raw, kind) {
  if (typeof raw !== 'string') {
    throw new AppError(
      kind === 'CEP' ? 'CEP inválido. Informe 8 dígitos.' : 'CNPJ inválido. Verifique os 14 dígitos informados.',
      400,
      kind === 'CEP' ? 'INVALID_CEP' : 'INVALID_CNPJ'
    );
  }
  const trimmed = raw.trim();
  if (kind === 'CEP') {
    if (!/^\d{5}-?\d{3}$/.test(trimmed)) {
      throw new AppError('CEP inválido. Informe 8 dígitos (ex: 01001-000).', 400, 'INVALID_CEP');
    }
    return;
  }
  // CNPJ aceita apenas dígitos, pontos, hífen e barra (sem "..", letras, query/fragment ou path traversal)
  if (trimmed.includes('..') || !/^[\d.\-\/\s]{14,20}$/.test(trimmed)) {
    throw new AppError('CNPJ malformado. Informe apenas os 14 dígitos.', 400, 'INVALID_CNPJ');
  }
}

/**
 * Consulta dados públicos do CNPJ na API CNPJ.ws (https://publica.cnpj.ws/cnpj/{cnpj})
 * com validação estrita, cache TTL de 10 min (respeitando 3 req/min), timeout e normalização completa.
 */
async function lookupCnpj(
  rawCnpj,
  { fetchImpl = global.fetch, timeoutMs = DEFAULT_TIMEOUT_MS, useCache = fetchImpl === global.fetch } = {}
) {
  assertStrictDocumentInput(rawCnpj, 'CNPJ');
  const cnpj = digitsOnly(rawCnpj);
  if (!isValidCnpj(cnpj)) {
    throw new AppError('CNPJ inválido. Verifique os 14 dígitos informados.', 400, 'INVALID_CNPJ');
  }

  if (useCache) {
    const cached = getCachedCnpj(cnpj);
    if (cached) return cached;
  }

  const response = await fetchWithTimeout(`${CNPJ_WS_BASE_URL}/${cnpj}`, {
    fetchImpl,
    timeoutMs,
  });

  const data = await response.json().catch(() => ({}));

  if (response.status === 404) {
    throw new AppError('CNPJ não encontrado na base da Receita Federal.', 404, 'CNPJ_NOT_FOUND');
  }
  if (response.status === 429) {
    throw new AppError(
      'Limite temporário de 3 consultas por minuto na API CNPJ.ws atingido. Aguarde alguns segundos.',
      429,
      'CNPJ_WS_RATE_LIMIT'
    );
  }
  if (response.status === 400) {
    throw new AppError(
      data.detalhes || data.titulo || 'CNPJ inválido na API CNPJ.ws.',
      400,
      'INVALID_CNPJ'
    );
  }
  if (!response.ok) {
    throw new AppError(
      data.detalhes || data.titulo || data.message || 'Erro ao consultar CNPJ na API CNPJ.ws.',
      502,
      'CNPJ_WS_ERROR'
    );
  }

  const est =
    data.estabelecimento && typeof data.estabelecimento === 'object'
      ? data.estabelecimento
      : {};

  const tipoLogradouro = est.tipo_logradouro ? `${String(est.tipo_logradouro).trim()} ` : '';
  const logradouroBase = est.logradouro ? String(est.logradouro).trim() : '';
  const address = `${tipoLogradouro}${logradouroBase}`.trim();

  const phone1 = digitsOnly(`${est.ddd1 || ''}${est.telefone1 || ''}`);
  const phone2 = digitsOnly(`${est.ddd2 || ''}${est.telefone2 || ''}`);
  const rawPhone = phone1.length >= 10 ? phone1 : phone2.length >= 10 ? phone2 : '';
  const phone = rawPhone || '11999999999';

  const normalized = {
    cnpj,
    cnpjRaiz: String(data.cnpj_raiz || cnpj.slice(0, 8)).trim(),
    razaoSocial: String(data.razao_social || est.nome_fantasia || '').trim(),
    nomeFantasia: est.nome_fantasia ? String(est.nome_fantasia).trim() : null,
    situacaoCadastral: est.situacao_cadastral ? String(est.situacao_cadastral).trim() : null,
    porte: data.porte?.descricao ? String(data.porte.descricao).trim() : null,
    naturezaJuridica: data.natureza_juridica?.descricao
      ? String(data.natureza_juridica.descricao).trim()
      : null,
    atividadePrincipal: est.atividade_principal?.descricao
      ? String(est.atividade_principal.descricao).trim()
      : null,
    postalCode: digitsOnly(est.cep || ''),
    address: address || 'Endereço Comercial',
    addressNumber: String(est.numero || 'S/N').trim(),
    complemento: est.complemento ? String(est.complemento).trim() : null,
    province: String(est.bairro || 'Centro').trim(),
    city: String(est.cidade?.nome || '').trim(),
    uf: String(est.estado?.sigla || '').trim().toUpperCase(),
    phone,
    email: est.email ? String(est.email).trim().toLowerCase() : null,
    atualizadoEm: est.atualizado_em || data.atualizado_em || null,
  };

  if (useCache) {
    setCachedCnpj(cnpj, normalized);
  }

  return normalized;
}

/**
 * Consulta endereço pelo CEP no ViaCEP (fallback de onboarding para CPF).
 */
async function lookupCep(rawCep, { fetchImpl = global.fetch, timeoutMs = 5000 } = {}) {
  assertStrictDocumentInput(rawCep, 'CEP');
  const cep = digitsOnly(rawCep);
  if (cep.length !== 8) {
    throw new AppError('CEP inválido. Informe 8 dígitos.', 400, 'INVALID_CEP');
  }

  const response = await fetchWithTimeout(`https://viacep.com.br/ws/${cep}/json/`, {
    fetchImpl,
    timeoutMs,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.erro === true) {
    throw new AppError('CEP não encontrado no ViaCEP.', 404, 'CEP_NOT_FOUND');
  }

  return {
    postalCode: cep,
    address: String(data.logradouro || '').trim(),
    province: String(data.bairro || '').trim(),
    city: String(data.localidade || '').trim(),
    uf: String(data.uf || '').trim().toUpperCase(),
  };
}

module.exports = {
  CNPJ_WS_BASE_URL,
  digitsOnly,
  isValidCnpj,
  isValidCpf,
  assertStrictDocumentInput,
  clearCnpjCache,
  lookupCnpj,
  lookupCep,
};
