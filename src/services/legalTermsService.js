'use strict';

const crypto = require('crypto');
const { AppError } = require('../lib/errors');

const LEGAL_DOCUMENTS_RAW = {
  INSTITUTION_TERMS: {
    documentType: 'INSTITUTION_TERMS',
    version: '1.0.0-2026-12',
    effectiveDate: '2026-12-10',
    title: 'Termos de Uso, Split de Pagamentos, Regras de Saque e Responsabilidade Fiscal (Organizador CNPJ)',
    shortTitle: 'Termos do Organizador (CNPJ)',
    summaryBullets: [
      'A Cortex Technologia fornece software SaaS cashless e não atua como banco ou custodiante de recursos.',
      'Recargas online (Pix Woovi D+0 e Cartão Asaas) sofrem Split automático na origem: a receita do evento vai direto para a titularidade do CNPJ cadastrado, sem bitributação na Cortex.',
      'O saque do saldo de Cartão de Crédito na subconta Asaas exige aprovação cadastral (KYC/Banco Central) e é liberado exclusivamente para conta/chave vinculada ao mesmo CNPJ.',
      'A instituição é integralmente responsável pelas vendas nas barracas, pela regra de reembolso/doação de saldo residual e por eventuais chargebacks.',
    ],
    sections: [
      {
        heading: '1. Natureza do Serviço e Papel da Cortex Technologia',
        body: 'A Cortex Technologia disponibiliza a plataforma SaaS CortexKerme para gestão de pagamentos cashless por cartão QR Code em quermesses, festas, feiras e eventos. A Cortex Technologia atua exclusivamente como fornecedora de tecnologia e intermediação técnica de Split, não atuando como instituição financeira, banco comercial ou custodiante de valores de terceiros.',
      },
      {
        heading: '2. Gateways Regulados, Split Automático e Taxa de Conveniência',
        body: 'As recargas online são processadas diretamente por instituições de pagamento parceiras reguladas: Woovi/OpenPix (para Pix) e Asaas (para Cartão de Crédito em valores a partir de R$ 25,00). O participante paga a Taxa de Conveniência calculada por Gross-Up para custear integralmente as tarifas dos gateways. Sobre o valor líquido creditado no cartão QR (creditAmountCents), aplica-se a comissão contratual da Cortex Technologia (padrão 4,00% online via Split na origem; e comissão pós-evento sobre o volume recarregado no Caixa Físico, padrão 3,00%). Os valores pertencentes à instituição organizadora nunca transitam como faturamento próprio da Cortex Technologia.',
      },
      {
        heading: '3. Regras de Subconta White-Label, KYC e Saque do Caixa do CNPJ',
        body: 'Ao ativar os recebimentos no painel administrativo, a instituição autoriza o provisionamento automatizado de recebedor na Woovi (via Chave Pix do CNPJ) e de subconta White-Label no Asaas vinculada ao mesmo CNPJ. As recargas via Pix liquidam em D+0 conforme política da Woovi. Os valores recebidos via Cartão de Crédito ficam disponíveis na subconta Asaas segundo o prazo padrão de liquidação de cartão (D+30 ou conforme antecipação contratada) e têm saque condicionado à aprovação cadastral obrigatória (KYC/prevenção à lavagem de dinheiro exigida pelo Banco Central) exclusivamente para conta bancária ou Chave Pix de mesma titularidade do CNPJ cadastrado. Recomenda-se concluir a ativação e validação cadastral com no mínimo 3 a 5 dias de antecedência do evento.',
      },
      {
        heading: '4. Responsabilidade Fiscal, Reembolsos, Doação Residual e Chargeback',
        body: 'A instituição organizadora assume total responsabilidade tributária, fiscal e consumerista pelos produtos e serviços comercializados nas barracas do evento, pela definição e divulgação da política de reembolso (allowRefunds) e pela conversão atômica de saldos residuais em doação ao encerramento do evento (RESIDUAL_DONATION), devendo dar ciência prévia aos participantes nos cartões impressos e nos caixas. Eventuais contestações de compras em cartão de crédito (chargebacks) e estornos solicitados por portadores são de responsabilidade exclusiva da instituição recebedora.',
      },
      {
        heading: '5. Operadores, Segurança de Acesso e Registro Eletrônico (LGPD / Marco Civil)',
        body: 'O representante legal declara possuir poderes para vincular o CNPJ informado, responsabilizando-se pela guarda das senhas e pelos operadores cadastrados nos perfis de Caixa e Barraca. Em conformidade com a Lei Geral de Proteção de Dados (Lei nº 13.709/2018) e o Marco Civil da Internet (Lei nº 12.965/2014), este aceite é gravado de forma imutável no banco de dados com data/hora UTC, endereço IP, navegador (User-Agent), versão e hash criptográfico SHA-256 deste texto integral.',
      },
    ],
  },

  PARTICIPANT_RECHARGE_TERMS: {
    documentType: 'PARTICIPANT_RECHARGE_TERMS',
    version: '1.0.0-2026-12',
    effectiveDate: '2026-12-10',
    title: 'Termos de Uso do Cartão Cashless, Taxa de Conveniência e Saldo Residual (Participante)',
    shortTitle: 'Termos do Cartão Cashless',
    summaryBullets: [
      'O valor escolhido em "Crédito no Cartão" entra integralmente no seu cartão QR Code para consumo nas barracas deste evento.',
      'A Taxa de Conveniência cobre os custos operacionais do meio de pagamento online (Pix ou Cartão) e não é convertida em saldo de consumo nem reembolsável após aprovação.',
      'O cartão QR é ao portador: em caso de perda, procure o Caixa Central informando o código curto (ex: KRM-XXXX) para bloqueio e transferência de saldo.',
      'Reembolsos e destinação de saldo residual seguem a regra divulgada pela instituição organizadora deste evento.',
    ],
    sections: [
      {
        heading: '1. Uso do Cartão Cashless QR Code',
        body: 'O cartão cashless com QR Code permite o consumo exclusivo nas barracas e atrações vinculadas ao evento identificado nesta página. O saldo é mantido em centavos inteiros no livro-razão eletrônico do evento e debitado instantaneamente mediante leitura do QR Code na barraca.',
      },
      {
        heading: '2. Taxa de Conveniência no Pagamento Online',
        body: 'Para viabilizar a recarga online via Pix ou Cartão de Crédito sem desconto sobre o consumo da festa, é exibida de forma transparente antes do pagamento a Taxa de Conveniência, somada ao Crédito no Cartão para compor o Total a Pagar. Após a liquidação do pagamento pelo gateway, o valor do Crédito entra no cartão QR e a Taxa de Conveniência não é reembolsável por corresponder ao custo de processamento bancário.',
      },
      {
        heading: '3. Regras de Reembolso e Saldo Residual do Evento',
        body: 'A possibilidade de saque/reembolso de saldo não utilizado no Caixa Central e a conversão automática de eventuais saldos residuais em doação ao encerramento oficial do evento seguem estritamente a regra definida e exibida nesta tela pela instituição organizadora responsável pelo evento.',
      },
      {
        heading: '4. Cartão ao Portador e Procedimento em Caso de Perda',
        body: 'O cartão QR Code funciona ao portador. Guarde-o com cuidado e anote ou fotografe o código curto (ex: KRM-4829). Em caso de perda ou extravio, dirija-se imediatamente ao Caixa Central do evento para solicitar o bloqueio do cartão antigo e a transferência atômica do saldo remanescente para um novo cartão.',
      },
      {
        heading: '5. Segurança de Pagamento e Registro de Aceite (LGPD)',
        body: 'Os dados de cartão de crédito são tokenizados diretamente no navegador e nunca trafegam brutos pelos servidores da CortexKerme. Para fins de auditoria e segurança jurídica, este aceite eletrônico é registrado juntamente com a data/hora, endereço IP, dispositivo, versão e hash SHA-256 deste documento.',
      },
    ],
  },
};

function buildDocumentWithHash(rawDoc) {
  const fullText = [
    `${rawDoc.title} (Versão ${rawDoc.version} — Vigência ${rawDoc.effectiveDate})`,
    ...rawDoc.sections.map((s) => `${s.heading}\n${s.body}`),
  ].join('\n\n');

  const hashSha256 = crypto.createHash('sha256').update(fullText, 'utf8').digest('hex');

  return {
    ...rawDoc,
    fullText,
    hashSha256,
  };
}

const LEGAL_DOCUMENTS = {
  INSTITUTION_TERMS: buildDocumentWithHash(LEGAL_DOCUMENTS_RAW.INSTITUTION_TERMS),
  PARTICIPANT_RECHARGE_TERMS: buildDocumentWithHash(
    LEGAL_DOCUMENTS_RAW.PARTICIPANT_RECHARGE_TERMS
  ),
};

function getLegalDocument(documentType) {
  const key = String(documentType || '').trim().toUpperCase();
  const doc = LEGAL_DOCUMENTS[key];
  if (!doc) {
    throw new AppError('Documento legal não encontrado.', 404, 'LEGAL_DOCUMENT_NOT_FOUND');
  }
  return doc;
}

/**
 * Valida se o cliente aceitou explicitamente a versão vigente do termo legal.
 */
function assertTermsAccepted({ acceptedTerms, termsVersion }, documentType) {
  const doc = getLegalDocument(documentType);

  if (acceptedTerms !== true) {
    throw new AppError(
      'É obrigatório ler e aceitar os Termos de Uso vigentes para prosseguir.',
      400,
      'TERMS_ACCEPTANCE_REQUIRED',
      {
        documentType: doc.documentType,
        requiredVersion: doc.version,
      }
    );
  }

  if (termsVersion && String(termsVersion).trim() !== doc.version) {
    throw new AppError(
      `A versão dos termos foi atualizada. Recarregue e aceite a versão vigente (${doc.version}).`,
      409,
      'TERMS_VERSION_OUTDATED',
      {
        documentType: doc.documentType,
        requiredVersion: doc.version,
      }
    );
  }

  return doc;
}

/**
 * Grava registro imutável de aceite legal (com hash SHA-256, IP, User-Agent e snapshot de metadados).
 */
async function recordLegalAcceptance(
  db,
  {
    documentType,
    organizationId = null,
    userId = null,
    eventId = null,
    cardId = null,
    paymentIntentId = null,
    signerName = null,
    signerDocument = null,
    signerEmail = null,
    ipAddress = null,
    userAgent = null,
    metadataJson = null,
  }
) {
  const doc = getLegalDocument(documentType);
  const safeUserAgent = userAgent ? String(userAgent).slice(0, 512) : null;
  const safeIp = ipAddress ? String(ipAddress).slice(0, 128) : null;

  return db.legalAcceptance.create({
    data: {
      documentType: doc.documentType,
      documentVersion: doc.version,
      documentHashSha256: doc.hashSha256,
      organizationId,
      userId,
      eventId,
      cardId,
      paymentIntentId,
      signerName: signerName ? String(signerName).slice(0, 140) : null,
      signerDocument: signerDocument ? String(signerDocument).slice(0, 30) : null,
      signerEmail: signerEmail ? String(signerEmail).slice(0, 160) : null,
      ipAddress: safeIp,
      userAgent: safeUserAgent,
      metadataJson,
    },
  });
}

module.exports = {
  LEGAL_DOCUMENTS,
  getLegalDocument,
  assertTermsAccepted,
  recordLegalAcceptance,
};
