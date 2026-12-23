/**
 * Word-for-word texts the information form refusal check lets through (#1222, Caleb's decision of October 26). Each is
 * conference-approved wording copied from the Adventurer club forms; some contain words the sensitive-text check reads as
 * a health or family question ("parents", "insurance", "without limitation") though nothing here asks one.
 *
 * A text is exempt only when a description, section text, label or help text is EXACTLY one of these (whitespace
 * normalized, nothing else): no substring or prefix matching, so any edit brings the normal check back. Field keys,
 * types, options and every other refusal are unaffected. No imports, so the templates and the check can share it.
 *
 * The conference's own name is a named placeholder in the wording (`{theOrganizationName}`, #2026), because the name comes
 * from Platform settings. A text matches when its words are exactly the allowlisted words and each placeholder holds a name:
 * up to 150 characters of anything the organization name setting allows (so full stops, colons and brackets are fine) except
 * line breaks and the characters { } < >. The same name must appear at every place the placeholder appears: a form made under
 * an earlier name keeps passing, a different name in each place does not. The caller may also refuse a name that would itself
 * read as sensitive (`isVerbatimAllowedText`'s second argument).
 */

export const ADVENTURER_PURPOSE_STATEMENT = "The purpose of having an Adventurer Program is to provide opportunities for parents and children to work together for the purpose of bonding, nurturing, and strengthening the family unit for the good of its children. The program is designed for children pre-school age through grade 4 along with their parents. We, the undersigned, have read, understand, and are in full agreement with the purpose of Adventuring and agree to support this program throughout those means with which the Lord has blessed this church including finances, staff volunteers, securing a place to meet, transportation on outings, and other such needs as may arise in the fulfillment of this ministry and to assist and support the work of the Adventurer ministry in the conference.";

export const ADVENTURER_ANNUAL_INTRO = "To be completed and submitted to the conference office each school year before October 1 by the Adventurer Leader. This form registers your club with the conference office for the current year, updates contact information for newsletters, qualifies your club to be invited to conference-wide Adventurer events, and ensures Adventurer participants are added to the conference insurance.";

export const ADVENTURER_PHOTO_RELEASE_TEXT = "I hereby grant permission and authorize {theOrganizationName} and its affiliated Adventurer Clubs the irrevocable right to use, reproduce and publish photographs and videos taken of me and/or the undersigned minor children, and our names, for use for all purposes, in any form, and in any and all media, including, without limitation, printed publications, websites, and outreach purposes, in any manner or in any medium. I understand that such photographs and video recordings of me may be placed on the Internet. I release {theOrganizationName} and its affiliated Adventurer Clubs from any expectation of confidentiality for the undersigned minor children and myself and attest that I am the parent or legal guardian of the children listed below and that I have the authority to consent and allow {theOrganizationName} and its affiliated Adventurer Clubs to use their photographs, videos, and names. I acknowledge that since participation is voluntary, neither the minor children nor I will receive any financial compensation. I agree that participation in any publication and website produced by {theOrganizationName} and its affiliated Adventurer Clubs confers no rights of ownership to me whatsoever and I hereby waive the right to approve the final product. I release {theOrganizationName}, its affiliated Adventurer Clubs, its contractors, and its employees from liability for any claims by me or any third party in connection with my participation or the participation of the undersigned minor children. I agree that all such portraits, pictures, photographs, video and audio recordings, and any reproductions thereof, and all plates, negatives, recording tape and digital files are and shall remain the property of {theOrganizationName} and its affiliated Adventurer Clubs. This release is binding on me and my heirs, assigns and personal representatives.";

export const ADVENTURER_PARENT_GUARDIAN_NAME_LABEL = "Parent/Guardian Name";
export const ADVENTURER_PARENT_GUARDIAN_SIGNATURE_LABEL = "Parent/Guardian Signature";
export const ADVENTURER_CHILD_PARENT_ACTIVITY_LABEL = "Held a Child/Parent activity?";

/** The conference's own Spanish wording of these texts and labels (obvious typos fixed). */
export const ADVENTURER_PURPOSE_STATEMENT_ES = "El propósito de tener un Programa de Aventureros es proporcionar oportunidades para que los padres y los niños trabajen juntos con el propósito de unir, nutrir y fortalecer la unidad familiar para el bien de sus hijos. El programa está diseñado para niños en edad preescolar hasta el cuarto grado junto con sus padres. Nosotros, los abajo firmantes, hemos leído, entendido y estamos totalmente de acuerdo con el propósito de Aventurarse y estamos de acuerdo en apoyar este programa a través de aquellos medios con los que el Señor ha bendecido a esta iglesia, incluyendo las finanzas, el personal voluntario, la obtención de un lugar para reunirse, el transporte en las salidas, y otras necesidades que puedan surgir en el cumplimiento de este ministerio y para ayudar y apoyar el trabajo del ministerio de Aventurarse en la conferencia.";

export const ADVENTURER_ANNUAL_INTRO_ES = "Debe ser completado y entregado a la oficina de la conferencia cada año escolar antes del 1 de Octubre por el líder aventurero. Este formulario registra a su club en la oficina de la conferencia para el año en curso, actualiza la información de contacto para los boletines, califica a su club para ser invitado a los eventos de Aventureros de toda la conferencia, y asegura que los participantes de Aventureros sean agregados al seguro de la conferencia.";

export const ADVENTURER_PHOTO_RELEASE_TEXT_ES = "Por la presente concedo permiso y autorizo a la {organizationName} y sus Clubes de Aventureros afiliados el derecho irrevocable a utilizar, reproducir y publicar fotografías y vídeos tomados de mí y/o de los hijos menores de edad abajo firmantes, y nuestros nombres, para su uso para todos los fines, en cualquier forma y en cualquier medio de comunicación, incluyendo, sin limitación, publicaciones impresas, sitios web, y fines de divulgación, de cualquier manera o en cualquier medio. Entiendo que dichas fotografías y grabaciones de vídeo de mí pueden ser colocadas en el Internet. Libero a la {organizationName} y a sus Clubes de Aventureros afiliados de cualquier expectativa de confidencialidad para los menores de edad abajo firmantes y para mí mismo, y doy fe de que soy el padre o guardián legal de los niños listados abajo y que tengo la autoridad para consentir y permitir que la {organizationName} y sus Clubes de Aventureros afiliados utilicen sus fotografías, videos y nombres. Reconozco que, dado que la participación es voluntaria, ni los hijos menores ni yo recibiremos ninguna compensación económica. Estoy de acuerdo en que la participación en cualquier publicación y sitio web producido por la {organizationName} y sus Clubes de Aventureros afiliados no me confiere ningún derecho de propiedad y por la presente renuncio al derecho de aprobar el producto final. Libero a la {organizationName}, a sus Clubes de Aventureros afiliados, a sus contratistas y a sus empleados de toda responsabilidad por cualquier reclamo mío o de terceros en relación con mi participación o la participación de los niños menores de edad abajo firmantes. Estoy de acuerdo en que todos los retratos, imágenes, fotografías, grabaciones de vídeo y audio, y cualquier reproducción de los mismos, así como todas las placas, negativos, cintas de grabación y archivos digitales son y seguirán siendo propiedad de la {organizationName} y sus Clubes de Aventureros afiliados. Esta liberación es vinculante para mí y mis herederos, cesionarios y representantes personales.";

export const ADVENTURER_PARENT_GUARDIAN_NAME_LABEL_ES = "Nombre de los padres";
export const ADVENTURER_PARENT_GUARDIAN_SIGNATURE_LABEL_ES = "Firma del padre/tutor";
export const ADVENTURER_CHILD_PARENT_ACTIVITY_LABEL_ES = "¿Ha celebrado una actividad para niños y padres este mes?";

export const VERBATIM_ALLOWED_TEXTS: readonly string[] = [
  ADVENTURER_PURPOSE_STATEMENT,
  ADVENTURER_ANNUAL_INTRO,
  ADVENTURER_PHOTO_RELEASE_TEXT,
  ADVENTURER_PARENT_GUARDIAN_NAME_LABEL,
  ADVENTURER_PARENT_GUARDIAN_SIGNATURE_LABEL,
  ADVENTURER_CHILD_PARENT_ACTIVITY_LABEL,
  ADVENTURER_PURPOSE_STATEMENT_ES,
  ADVENTURER_ANNUAL_INTRO_ES,
  ADVENTURER_PHOTO_RELEASE_TEXT_ES,
  ADVENTURER_PARENT_GUARDIAN_NAME_LABEL_ES,
  ADVENTURER_PARENT_GUARDIAN_SIGNATURE_LABEL_ES,
  ADVENTURER_CHILD_PARENT_ACTIVITY_LABEL_ES,
];

function normalizeWhitespace(text: string) {
  return text.replace(/\s+/g, " ").trim();
}

const PLACEHOLDER = /\{([A-Za-z]+)\}/g;
/** What a name placeholder may hold: any character the organization name setting allows, except line breaks and { } < >. */
const NAME = "[^\\r\\n<>{}]{1,150}?";
/** `{theOrganizationName}` always holds the word "the" first. */
const SLOT_SOURCE: Record<string, string> = { theOrganizationName: `the ${NAME}` };

const exact = new Set<string>();
const patterned: RegExp[] = [];
for (const text of VERBATIM_ALLOWED_TEXTS.map(normalizeWhitespace)) {
  if (!/\{[A-Za-z]+\}/.test(text)) {
    exact.add(text);
    continue;
  }
  const seen = new Map<string, number>();
  let source = "";
  let last = 0;
  for (const match of text.matchAll(PLACEHOLDER)) {
    source += text.slice(last, match.index).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const name = match[1]!;
    const group = seen.get(name);
    if (group !== undefined) source += `\\${group}`;
    else {
      seen.set(name, seen.size + 1);
      source += `(${SLOT_SOURCE[name] ?? NAME})`;
    }
    last = match.index + match[0].length;
  }
  source += text.slice(last).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  patterned.push(new RegExp(`^${source}$`));
}

/**
 * True only when the WHOLE text equals an allowlisted string (whitespace normalized), with each name placeholder holding a plain
 * name. `slotAcceptable` lets the caller refuse a name that would itself be read as sensitive.
 */
export function isVerbatimAllowedText(text: string | undefined | null, slotAcceptable?: (name: string) => boolean): boolean {
  if (typeof text !== "string") return false;
  const normalized = normalizeWhitespace(text);
  if (exact.has(normalized)) return true;
  return patterned.some((pattern) => {
    const match = pattern.exec(normalized);
    return match !== null && (!slotAcceptable || match.slice(1).every((name) => slotAcceptable(name ?? "")));
  });
}
