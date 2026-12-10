import forge from 'node-forge';
import { SignedXml } from 'xml-crypto';
import JSZip from 'jszip';

export interface CdtParsedInfo {
  privateKeyPem: string;
  certificatePem: string;
  subject: string;
  validFrom: string;
  validTo: string;
}

export function parseCdtPfx(pfxBuffer: Buffer, password: string): CdtParsedInfo {
  const p12Der = forge.util.createBuffer(pfxBuffer.toString('binary'));
  const p12Asn1 = forge.asn1.fromDer(p12Der);
  const p12 = forge.pkcs12.pkcs12FromAsn1(p12Asn1, false, password);

  const keyBags = p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[
    forge.pki.oids.pkcs8ShroudedKeyBag
  ] || p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag];

  const certBags = p12.getBags({ bagType: forge.pki.oids.certBag })[
    forge.pki.oids.certBag
  ];

  if (!keyBags || keyBags.length === 0 || !keyBags[0].key) {
    throw new Error('El certificado CDT (.pfx/.p12) no contiene una clave privada válida.');
  }
  if (!certBags || certBags.length === 0 || !certBags[0].cert) {
    throw new Error('El certificado CDT (.pfx/.p12) no contiene un certificado X.509 válido.');
  }

  const privateKeyPem = forge.pki.privateKeyToPem(keyBags[0].key);
  const cert = certBags[0].cert;
  const certificatePem = forge.pki.certificateToPem(cert);
  const cnAttr = cert.subject.attributes.find((a) => a.shortName === 'CN' || a.name === 'commonName');

  return {
    privateKeyPem,
    certificatePem,
    subject: String(cnAttr?.value || 'CDT SUNAT'),
    validFrom: cert.validity.notBefore.toISOString(),
    validTo: cert.validity.notAfter.toISOString(),
  };
}

function escapeXml(val: string): string {
  return String(val || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface SunatInvoiceInput {
  documentTypeCode: '01' | '03'; // 01=Factura, 03=Boleta
  series: string;
  correlative: string;
  issueDate: string; // YYYY-MM-DD
  issueTime: string; // HH:mm:ss
  currency: string; // PEN | USD
  emitterRuc: string;
  emitterBusinessName: string;
  emitterAddress: string;
  emitterUbigeo?: string;
  customerDocType: '6' | '1'; // 6=RUC, 1=DNI
  customerDocNumber: string;
  customerBusinessName: string;
  description: string;
  subtotal: number;
  igv: number;
  total: number;
  igvPercent: number;
}

export function buildSunatInvoiceXml(input: SunatInvoiceInput): string {
  const invoiceId = `${input.series}-${input.correlative}`;
  const sub = input.subtotal.toFixed(2);
  const igv = input.igv.toFixed(2);
  const tot = input.total.toFixed(2);
  const igvPct = input.igvPercent.toFixed(2);
  const cur = escapeXml(input.currency || 'PEN');

  return `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
         xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
         xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"
         xmlns:ext="urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2">
  <ext:UBLExtensions>
    <ext:UBLExtension>
      <ext:ExtensionContent></ext:ExtensionContent>
    </ext:UBLExtension>
  </ext:UBLExtensions>
  <cbc:UBLVersionID>2.1</cbc:UBLVersionID>
  <cbc:CustomizationID>2.0</cbc:CustomizationID>
  <cbc:ID>${escapeXml(invoiceId)}</cbc:ID>
  <cbc:IssueDate>${escapeXml(input.issueDate)}</cbc:IssueDate>
  <cbc:IssueTime>${escapeXml(input.issueTime)}</cbc:IssueTime>
  <cbc:InvoiceTypeCode listID="0101">${input.documentTypeCode}</cbc:InvoiceTypeCode>
  <cbc:DocumentCurrencyCode>${cur}</cbc:DocumentCurrencyCode>
  <cac:Signature>
    <cbc:ID>SignSUNAT</cbc:ID>
    <cac:SignatoryParty>
      <cac:PartyIdentification>
        <cbc:ID>${escapeXml(input.emitterRuc)}</cbc:ID>
      </cac:PartyIdentification>
      <cac:PartyName>
        <cbc:Name><![CDATA[${input.emitterBusinessName}]]></cbc:Name>
      </cac:PartyName>
    </cac:SignatoryParty>
    <cac:DigitalSignatureAttachment>
      <cac:ExternalReference>
        <cbc:URI>#SignSUNAT</cbc:URI>
      </cac:ExternalReference>
    </cac:DigitalSignatureAttachment>
  </cac:Signature>
  <cac:AccountingSupplierParty>
    <cac:Party>
      <cac:PartyIdentification>
        <cbc:ID schemeID="6">${escapeXml(input.emitterRuc)}</cbc:ID>
      </cac:PartyIdentification>
      <cac:PartyLegalEntity>
        <cbc:RegistrationName><![CDATA[${input.emitterBusinessName}]]></cbc:RegistrationName>
        <cac:RegistrationAddress>
          <cbc:ID>${escapeXml(input.emitterUbigeo || '150101')}</cbc:ID>
          <cbc:AddressTypeCode>0000</cbc:AddressTypeCode>
          <cac:AddressLine>
            <cbc:Line><![CDATA[${input.emitterAddress || 'Lima, Perú'}]]></cbc:Line>
          </cac:AddressLine>
          <cac:Country>
            <cbc:IdentificationCode>PE</cbc:IdentificationCode>
          </cac:Country>
        </cac:RegistrationAddress>
      </cac:PartyLegalEntity>
    </cac:Party>
  </cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty>
    <cac:Party>
      <cac:PartyIdentification>
        <cbc:ID schemeID="${input.customerDocType}">${escapeXml(input.customerDocNumber)}</cbc:ID>
      </cac:PartyIdentification>
      <cac:PartyLegalEntity>
        <cbc:RegistrationName><![CDATA[${input.customerBusinessName}]]></cbc:RegistrationName>
      </cac:PartyLegalEntity>
    </cac:Party>
  </cac:AccountingCustomerParty>
  <cac:TaxTotal>
    <cbc:TaxAmount currencyID="${cur}">${igv}</cbc:TaxAmount>
    <cac:TaxSubtotal>
      <cbc:TaxableAmount currencyID="${cur}">${sub}</cbc:TaxableAmount>
      <cbc:TaxAmount currencyID="${cur}">${igv}</cbc:TaxAmount>
      <cac:TaxCategory>
        <cac:TaxScheme>
          <cbc:ID>1000</cbc:ID>
          <cbc:Name>IGV</cbc:Name>
          <cbc:TaxTypeCode>VAT</cbc:TaxTypeCode>
        </cac:TaxScheme>
      </cac:TaxCategory>
    </cac:TaxSubtotal>
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount currencyID="${cur}">${sub}</cbc:LineExtensionAmount>
    <cbc:TaxInclusiveAmount currencyID="${cur}">${tot}</cbc:TaxInclusiveAmount>
    <cbc:PayableAmount currencyID="${cur}">${tot}</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
  <cac:InvoiceLine>
    <cbc:ID>1</cbc:ID>
    <cbc:InvoicedQuantity unitCode="ZZ">1</cbc:InvoicedQuantity>
    <cbc:LineExtensionAmount currencyID="${cur}">${sub}</cbc:LineExtensionAmount>
    <cac:PricingReference>
      <cac:AlternativeConditionPrice>
        <cbc:PriceAmount currencyID="${cur}">${tot}</cbc:PriceAmount>
        <cbc:PriceTypeCode>01</cbc:PriceTypeCode>
      </cac:AlternativeConditionPrice>
    </cac:PricingReference>
    <cac:TaxTotal>
      <cbc:TaxAmount currencyID="${cur}">${igv}</cbc:TaxAmount>
      <cac:TaxSubtotal>
        <cbc:TaxableAmount currencyID="${cur}">${sub}</cbc:TaxableAmount>
        <cbc:TaxAmount currencyID="${cur}">${igv}</cbc:TaxAmount>
        <cac:TaxCategory>
          <cbc:Percent>${igvPct}</cbc:Percent>
          <cbc:TaxExemptionReasonCode>10</cbc:TaxExemptionReasonCode>
          <cac:TaxScheme>
            <cbc:ID>1000</cbc:ID>
            <cbc:Name>IGV</cbc:Name>
            <cbc:TaxTypeCode>VAT</cbc:TaxTypeCode>
          </cac:TaxScheme>
        </cac:TaxCategory>
      </cac:TaxSubtotal>
    </cac:TaxTotal>
    <cac:Item>
      <cbc:Description><![CDATA[${input.description}]]></cbc:Description>
    </cac:Item>
    <cac:Price>
      <cbc:PriceAmount currencyID="${cur}">${sub}</cbc:PriceAmount>
    </cac:Price>
  </cac:InvoiceLine>
</Invoice>`;
}

export function signSunatXml(xml: string, pfxBuffer: Buffer, cdtPassword: string): string {
  const { privateKeyPem, certificatePem } = parseCdtPfx(pfxBuffer, cdtPassword);

  const sig = new SignedXml({
    privateKey: privateKeyPem,
    publicCert: certificatePem,
    canonicalizationAlgorithm: 'http://www.w3.org/2001/10/xml-exc-c14n#',
    signatureAlgorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
  });

  sig.addReference({
    xpath: "/*[local-name()='Invoice']",
    transforms: ['http://www.w3.org/2000/09/xmldsig#enveloped-signature'],
    digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256',
    uri: '',
    isEmptyUri: true,
  });

  sig.computeSignature(xml, {
    prefix: 'ds',
    attrs: { Id: 'SignSUNAT' },
    location: { reference: "//*[local-name()='ExtensionContent']", action: 'append' },
  });

  return sig.getSignedXml();
}

export interface SunatSendResult {
  accepted: boolean;
  sunatStatus: 'ACEPTADO' | 'RECHAZADO' | 'ERROR_CONEXION';
  responseCode: string;
  description: string;
  cdrXml?: string;
}

export async function sendBillToSunat(params: {
  environment: 'BETA' | 'PRODUCCION';
  emitterRuc: string;
  solUser: string;
  solPassword: string;
  fileName: string; // {RUC}-{TIPO}-{SERIE}-{CORRELATIVO}
  signedXml: string;
}): Promise<SunatSendResult> {
  const endpoint =
    params.environment === 'PRODUCCION'
      ? 'https://e-factura.sunat.gob.pe/ol-ti-itcpfegem/billService'
      : 'https://e-beta.sunat.gob.pe/ol-ti-itcpfegem-beta/billService';

  const zip = new JSZip();
  zip.file(`${params.fileName}.xml`, params.signedXml);
  const zipBase64 = await zip.generateAsync({ type: 'base64' });

  const username = `${params.emitterRuc}${params.solUser}`.trim();
  const soapEnvelope = `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"
                  xmlns:ser="http://service.sunat.gob.pe"
                  xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">
  <soapenv:Header>
    <wsse:Security>
      <wsse:UsernameToken>
        <wsse:Username>${escapeXml(username)}</wsse:Username>
        <wsse:Password>${escapeXml(params.solPassword)}</wsse:Password>
      </wsse:UsernameToken>
    </wsse:Security>
  </soapenv:Header>
  <soapenv:Body>
    <ser:sendBill>
      <fileName>${escapeXml(params.fileName)}.zip</fileName>
      <contentFile>${zipBase64}</contentFile>
    </ser:sendBill>
  </soapenv:Body>
</soapenv:Envelope>`;

  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/xml; charset=utf-8',
        SOAPAction: 'urn:sendBill',
      },
      body: soapEnvelope,
    });

    const respText = await resp.text();
    const appRespMatch = /<(?:[a-zA-Z0-9_-]+:)?applicationResponse>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?applicationResponse>/i.exec(
      respText
    );

    if (appRespMatch && appRespMatch[1]) {
      const cdrZipBuffer = Buffer.from(appRespMatch[1].replace(/\s+/g, ''), 'base64');
      const cdrZip = await JSZip.loadAsync(cdrZipBuffer);
      const xmlEntryName = Object.keys(cdrZip.files).find((n) => n.toLowerCase().endsWith('.xml'));
      const cdrXml = xmlEntryName ? await cdrZip.files[xmlEntryName].async('text') : '';

      const codeMatch = /<cbc:ResponseCode[^>]*>([^<]+)<\/cbc:ResponseCode>/i.exec(cdrXml);
      const descMatch = /<cbc:Description[^>]*>([^<]+)<\/cbc:Description>/i.exec(cdrXml);
      const responseCode = codeMatch?.[1]?.trim() || '0';
      const description = descMatch?.[1]?.trim() || 'Comprobante procesado por SUNAT.';
      const accepted = responseCode === '0';

      return {
        accepted,
        sunatStatus: accepted ? 'ACEPTADO' : 'RECHAZADO',
        responseCode,
        description,
        cdrXml,
      };
    }

    const faultCode = /<faultcode[^>]*>([^<]+)<\/faultcode>/i.exec(respText)?.[1]?.trim() || String(resp.status);
    const faultMsg = /<faultstring[^>]*>([^<]+)<\/faultstring>/i.exec(respText)?.[1]?.trim() || 'Error SOAP en SUNAT';

    return {
      accepted: false,
      sunatStatus: 'RECHAZADO',
      responseCode: faultCode,
      description: faultMsg,
    };
  } catch (err: any) {
    return {
      accepted: false,
      sunatStatus: 'ERROR_CONEXION',
      responseCode: 'NETWORK',
      description: err?.message || 'No se pudo conectar con el servicio SOAP de SUNAT.',
    };
  }
}
