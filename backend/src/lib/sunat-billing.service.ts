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

function numberToWordsEs(n: number): string {
  const units = ['', 'UNO', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE'];
  const teens = ['DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE', 'QUINCE', 'DIECISÉIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE'];
  const tens = ['', '', 'VEINTE', 'TREINTA', 'CUARENTA', 'CINCUENTA', 'SESENTA', 'SETENTA', 'OCHENTA', 'NOVENTA'];
  const hundreds = ['', 'CIENTO', 'DOSCIENTOS', 'TRESCIENTOS', 'CUATROCIENTOS', 'QUINIENTOS', 'SEISCIENTOS', 'SETECIENTOS', 'OCHOCIENTOS', 'NOVECIENTOS'];

  if (n === 0) return 'CERO';
  if (n === 100) return 'CIEN';

  const convertGroup = (num: number): string => {
    if (num === 0) return '';
    if (num === 100) return 'CIEN';
    let out = '';
    const c = Math.floor(num / 100);
    const rem = num % 100;
    if (c > 0) out += hundreds[c] + (rem > 0 ? ' ' : '');
    if (rem > 0) {
      if (rem < 10) out += units[rem];
      else if (rem < 20) out += teens[rem - 10];
      else if (rem === 20) out += 'VEINTE';
      else if (rem < 30) out += 'VEINTI' + units[rem - 20];
      else {
        const d = Math.floor(rem / 10);
        const u = rem % 10;
        out += tens[d] + (u > 0 ? ' Y ' + units[u] : '');
      }
    }
    return out;
  };

  const millions = Math.floor(n / 1_000_000);
  const thousands = Math.floor((n % 1_000_000) / 1000);
  const rest = n % 1000;
  const parts: string[] = [];

  if (millions > 0) {
    parts.push(millions === 1 ? 'UN MILLÓN' : `${convertGroup(millions)} MILLONES`);
  }
  if (thousands > 0) {
    parts.push(thousands === 1 ? 'MIL' : `${convertGroup(thousands)} MIL`);
  }
  if (rest > 0) {
    parts.push(convertGroup(rest));
  }
  return parts.join(' ').trim();
}

export function amountToSpanishLegend(amount: number, currency: string): string {
  const fixed = Math.max(0, amount).toFixed(2);
  const [intStr, decStr] = fixed.split('.');
  const intVal = parseInt(intStr, 10) || 0;
  const currencyName = currency === 'USD' ? 'DÓLARES AMERICANOS' : 'SOLES';
  return `SON ${numberToWordsEs(intVal)} CON ${decStr}/100 ${currencyName}`;
}

export function buildSunatInvoiceXml(input: SunatInvoiceInput): string {
  const invoiceId = `${input.series}-${input.correlative}`;
  const sub = input.subtotal.toFixed(2);
  const igv = input.igv.toFixed(2);
  const tot = input.total.toFixed(2);
  const igvPct = input.igvPercent.toFixed(2);
  const cur = escapeXml(input.currency || 'PEN');
  const legend = amountToSpanishLegend(input.total, input.currency || 'PEN');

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
  <cbc:InvoiceTypeCode listID="0101" listAgencyName="PE:SUNAT" listName="Tipo de Documento" listURI="urn:pe:gob:sunat:cpe:see:gem:catalogos:catalogo01">${input.documentTypeCode}</cbc:InvoiceTypeCode>
  <cbc:Note languageLocaleID="1000"><![CDATA[${legend}]]></cbc:Note>
  <cbc:DocumentCurrencyCode listID="ISO 4217 Alpha" listName="Currency" listAgencyName="United Nations Economic Commission for Europe">${cur}</cbc:DocumentCurrencyCode>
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
        <cbc:ID schemeID="6" schemeName="Documento de Identidad" schemeAgencyName="PE:SUNAT" schemeURI="urn:pe:gob:sunat:cpe:see:gem:catalogos:catalogo06">${escapeXml(input.emitterRuc)}</cbc:ID>
      </cac:PartyIdentification>
      <cac:PartyName>
        <cbc:Name><![CDATA[${input.emitterBusinessName}]]></cbc:Name>
      </cac:PartyName>
      <cac:PartyLegalEntity>
        <cbc:RegistrationName><![CDATA[${input.emitterBusinessName}]]></cbc:RegistrationName>
        <cac:RegistrationAddress>
          <cbc:ID schemeName="Ubigeos" schemeAgencyName="PE:INEI">${escapeXml(input.emitterUbigeo || '150101')}</cbc:ID>
          <cbc:AddressTypeCode listAgencyName="PE:SUNAT" listName="Establecimientos anexos">0000</cbc:AddressTypeCode>
          <cac:AddressLine>
            <cbc:Line><![CDATA[${input.emitterAddress || 'Lima, Perú'}]]></cbc:Line>
          </cac:AddressLine>
          <cac:Country>
            <cbc:IdentificationCode listID="ISO 3166-1" listAgencyName="United Nations Economic Commission for Europe" listName="Country">PE</cbc:IdentificationCode>
          </cac:Country>
        </cac:RegistrationAddress>
      </cac:PartyLegalEntity>
    </cac:Party>
  </cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty>
    <cac:Party>
      <cac:PartyIdentification>
        <cbc:ID schemeID="${input.customerDocType}" schemeName="Documento de Identidad" schemeAgencyName="PE:SUNAT" schemeURI="urn:pe:gob:sunat:cpe:see:gem:catalogos:catalogo06">${escapeXml(input.customerDocNumber)}</cbc:ID>
      </cac:PartyIdentification>
      <cac:PartyLegalEntity>
        <cbc:RegistrationName><![CDATA[${input.customerBusinessName}]]></cbc:RegistrationName>
      </cac:PartyLegalEntity>
    </cac:Party>
  </cac:AccountingCustomerParty>
  <cac:PaymentTerms>
    <cbc:ID>FormaPago</cbc:ID>
    <cbc:PaymentMeansID>Contado</cbc:PaymentMeansID>
  </cac:PaymentTerms>
  <cac:TaxTotal>
    <cbc:TaxAmount currencyID="${cur}">${igv}</cbc:TaxAmount>
    <cac:TaxSubtotal>
      <cbc:TaxableAmount currencyID="${cur}">${sub}</cbc:TaxableAmount>
      <cbc:TaxAmount currencyID="${cur}">${igv}</cbc:TaxAmount>
      <cac:TaxCategory>
        <cac:TaxScheme>
          <cbc:ID schemeID="UN/ECE 5153" schemeAgencyID="6">1000</cbc:ID>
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
    <cbc:InvoicedQuantity unitCode="ZZ" unitCodeListID="UN/ECE rec 20" unitCodeListAgencyName="United Nations Economic Commission for Europe">1</cbc:InvoicedQuantity>
    <cbc:LineExtensionAmount currencyID="${cur}">${sub}</cbc:LineExtensionAmount>
    <cac:PricingReference>
      <cac:AlternativeConditionPrice>
        <cbc:PriceAmount currencyID="${cur}">${tot}</cbc:PriceAmount>
        <cbc:PriceTypeCode listName="Tipo de Precio" listAgencyName="PE:SUNAT" listURI="urn:pe:gob:sunat:cpe:see:gem:catalogos:catalogo16">01</cbc:PriceTypeCode>
      </cac:AlternativeConditionPrice>
    </cac:PricingReference>
    <cac:TaxTotal>
      <cbc:TaxAmount currencyID="${cur}">${igv}</cbc:TaxAmount>
      <cac:TaxSubtotal>
        <cbc:TaxableAmount currencyID="${cur}">${sub}</cbc:TaxableAmount>
        <cbc:TaxAmount currencyID="${cur}">${igv}</cbc:TaxAmount>
        <cac:TaxCategory>
          <cbc:Percent>${igvPct}</cbc:Percent>
          <cbc:TaxExemptionReasonCode listAgencyName="PE:SUNAT" listName="Afectacion del IGV" listURI="urn:pe:gob:sunat:cpe:see:gem:catalogos:catalogo07">10</cbc:TaxExemptionReasonCode>
          <cac:TaxScheme>
            <cbc:ID schemeID="UN/ECE 5153" schemeAgencyID="6">1000</cbc:ID>
            <cbc:Name>IGV</cbc:Name>
            <cbc:TaxTypeCode>VAT</cbc:TaxTypeCode>
          </cac:TaxScheme>
        </cac:TaxCategory>
      </cac:TaxSubtotal>
    </cac:TaxTotal>
    <cac:Item>
      <cbc:Description><![CDATA[${input.description}]]></cbc:Description>
      <cac:CommodityClassification>
        <cbc:ItemClassificationCode listID="UNSPSC" listAgencyName="GS1 US" listName="Item Classification">81112500</cbc:ItemClassificationCode>
      </cac:CommodityClassification>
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
