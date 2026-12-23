import { ADVENTURER_ANNUAL_INTRO, ADVENTURER_CHILD_PARENT_ACTIVITY_LABEL, ADVENTURER_PARENT_GUARDIAN_NAME_LABEL, ADVENTURER_PARENT_GUARDIAN_SIGNATURE_LABEL, ADVENTURER_PHOTO_RELEASE_TEXT, ADVENTURER_PURPOSE_STATEMENT, ADVENTURER_PURPOSE_STATEMENT_ES } from "@/modules/information-forms/verbatim-texts";
import type { FormTemplate, RegistrationFormField } from "@/modules/forms/definition";

/**
 * The four Adventurer club forms (#1222) as information form templates, each with a Spanish twin. Each is a starting point: a system administrator
 * creates an information form from it in Admin → Information forms, edits it if needed and publishes it. The field lists
 * and wording come from the conference's own forms.
 *
 * They are information forms, so they pass the same refusal check as any other: no roster, health, medical or other
 * sensitive question. The annual registration's member list is the one exception (#1222): repeating rows of exactly name, age, level and what
 * the member is working on, allowed by `memberListRefusals` in `modules/information-forms/definition.ts`.
 * Nothing here imports `modules/information-forms/definition.ts`, which keeps the form definition module free of a cycle.
 */

export const ADVENTURER_LEVELS = ["Little Lamb", "Eager Beaver", "Busy Bee", "Sunbeam", "Builder", "Helping Hand"] as const;

/** The conference Youth Department contact line the application keeps from the original form. */
export const ADVENTURER_YOUTH_CONTACT = "{youthDepartmentContactLine}";

function field(id: string, key: string, label: string, type: RegistrationFormField["type"], required = false, extra: Partial<RegistrationFormField> = {}): RegistrationFormField {
  return { id: `field_${id}`, key, label, helpText: "", type, scope: "REGISTRATION", required, options: [], ...extra };
}

/** First and last name as two short fields under one heading, e.g. "Pastor — First name". */
function nameFields(prefix: string, group: string, required: boolean): RegistrationFormField[] {
  return [
    field(`${prefix}_first`, `${prefix}_first_name`, "First name", "TEXT", required, { group }),
    field(`${prefix}_last`, `${prefix}_last_name`, "Last name", "TEXT", required, { group }),
  ];
}

const wholeNumber = { ageBounds: { minimumAge: 0, maximumAge: 1000 } } as const;

const yesNo = ["Yes", "No"];

const adventurerClubApplication: FormTemplate = {
  key: "adventurer_club_application",
  name: "Adventurer Program Club Application",
  description: "A new Adventurer club's application to the conference: sponsoring church, leader, and the church board's typed signatures.",
  audience: "Information",
  definition: {
    title: "Adventurer Program Club Application",
    description: "To be completed one time only by the Adventurer Leader of a NEW CLUB, signed by the church board of the sponsoring church, and submitted to the conference office.",
    confirmationMessage: "Thank you. Your application has been received by the conference office.",
    sections: [
      { id: "adv_app_club", title: "The club", description: ADVENTURER_YOUTH_CONTACT, fields: [
        field("app_church", "sponsoring_church", "Sponsoring church", "TEXT", true),
        ...nameFields("pastor", "Pastor", true),
        ...nameFields("leader", "Elected Adventurer leader", true),
        field("app_address", "leader_address", "Address", "ADDRESS", true),
        field("app_email", "leader_email", "Email", "EMAIL", true),
        field("app_phone", "leader_phone", "Phone", "PHONE", true),
      ] },
      { id: "adv_app_signatures", title: "Purpose and church board signatures", description: ADVENTURER_PURPOSE_STATEMENT, fields: [
        field("app_date", "application_date", "Date", "DATE", true),
        field("app_sig_pastor", "signature_church_pastor", "Church Pastor (type your full name to sign)", "TEXT", true),
        field("app_sig_elder", "signature_head_elder", "Head Elder (type your full name to sign)", "TEXT", true),
        field("app_sig_clerk", "signature_church_clerk", "Church Clerk (type your full name to sign)", "TEXT", true),
        field("app_sig_director", "signature_club_director", "Club Director (type your full name to sign)", "TEXT", true),
        field("app_sig_board_1", "signature_board_member_1", "Other Board Member 1 (type your full name to sign)", "TEXT", false),
        field("app_sig_board_2", "signature_board_member_2", "Other Board Member 2 (type your full name to sign)", "TEXT", false),
        field("app_sig_board_3", "signature_board_member_3", "Other Board Member 3 (type your full name to sign)", "TEXT", false),
        field("app_sig_board_4", "signature_board_member_4", "Other Board Member 4 (type your full name to sign)", "TEXT", false),
      ] },
    ],
  },
};

const adventurerMonthlyReport: FormTemplate = {
  key: "adventurer_monthly_report",
  name: "Adventurer Monthly Report",
  description: "The Adventurer director's monthly report: meeting details, members by class, and the month's points typed in by the director.",
  audience: "Information",
  definition: {
    title: "Adventurer Monthly Report",
    description: "",
    confirmationMessage: "Thank you. Your monthly report has been received.",
    sections: [
      { id: "adv_rep_director", title: "Director and club", description: "", fields: [
        ...nameFields("director", "Director's name", true),
        field("rep_club", "club_and_church_name", "Club & church name", "TEXT", true),
        field("rep_month", "reporting_month", "Reporting month", "SELECT", true, { options: ["August", "September", "October", "November", "December", "January", "February", "March", "April", "May", "June", "July"] }),
        field("rep_phone", "director_phone", "Director phone", "PHONE", false),
        field("rep_email", "director_email", "Director email", "EMAIL", true),
      ] },
      { id: "adv_rep_meeting", title: "Regular meeting", description: "", fields: [
        field("rep_adventurers", "number_of_adventurers", "Number of Adventurers", "NUMBER", false, wholeNumber),
        field("rep_staff", "number_of_staff", "Number of staff", "NUMBER", false, wholeNumber),
        field("rep_time", "meeting_time", "Meeting time", "TEXT", false),
        field("rep_day", "meeting_day", "Meeting day", "SELECT", false, { options: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Sabbath"] }),
      ] },
      { id: "adv_rep_classes", title: "How many in each class", description: "", fields: ADVENTURER_LEVELS.map((level) => (
        field(`rep_class_${level.toLowerCase().replaceAll(" ", "_")}`, `class_${level.toLowerCase().replaceAll(" ", "_")}`, level, "NUMBER", false, wholeNumber)
      )) },
      { id: "adv_rep_points", title: "Monthly points", description: "Type in the points your club earned. Nothing here is added up for you.", fields: [
        field("rep_hours", "hours_in_meetings", "Number of hours in meetings this month", "NUMBER", false, { helpText: "One point per hour, maximum of 4.", ageBounds: { minimumAge: 0, maximumAge: 4 } }),
        field("rep_class_work", "working_on_class_work", "Working on class work this month?", "RADIO", false, { options: yesNo, helpText: "Yes = one point." }),
        field("rep_awards", "working_on_awards", "Working on awards this month?", "RADIO", false, { options: yesNo, helpText: "One point per award, maximum 3 points." }),
        field("rep_award_list", "awards_list", "Please list the awards", "LONG_TEXT", true, { conditional: { fieldKey: "working_on_awards", operator: "EQUALS", value: "Yes" } }),
        field("rep_trips", "field_trips_or_activities", "Field trips or extra-curricular activities", "LONG_TEXT", false, { helpText: "Describe them. One point possible." }),
        field("rep_child_activity", "child_family_activity", ADVENTURER_CHILD_PARENT_ACTIVITY_LABEL, "RADIO", false, { options: yesNo, helpText: "Yes = one point." }),
        field("rep_family_network", "family_network_meeting", "Held a Family Network Meeting this month?", "RADIO", false, { options: yesNo, helpText: "Yes = 2 points." }),
        field("rep_family_topics", "family_network_topics", "Please describe topics", "LONG_TEXT", true, { conditional: { fieldKey: "family_network_meeting", operator: "EQUALS", value: "Yes" } }),
      ] },
      { id: "adv_rep_events", title: "Events and projects", description: "", fields: [
        field("rep_events", "events_held_or_attended", "Please mark if your club held or participated in any of the following this month", "MULTISELECT", false, {
          options: ["Induction", "Investiture", "Fun Day", "Blessing Service", "Adventurer Sabbath", "Awards Day", "Adventurer Family Campout at Sunnydale", "Leadership Summit at Camp Heritage"],
          helpText: "10 points each.",
        }),
        field("rep_outreach", "outreach_projects", "Did your club do any evangelistic, outreach, or service projects this month?", "LONG_TEXT", false, { helpText: "Describe them. 3 bonus points." }),
        field("rep_total", "total_points", "Total points earned this month", "NUMBER", true, { helpText: "Please add your total points for this month.", ageBounds: { minimumAge: 0, maximumAge: 1000 } }),
      ] },
    ],
  },
};

const adventurerPhotoRelease: FormTemplate = {
  key: "adventurer_photo_video_release",
  name: "Adventurer Club Photo and Video Release",
  description: "Permission to use photographs and videos of a child at an Adventurer club, with typed signatures.",
  audience: "Information",
  definition: {
    title: "Adventurer Club Photo and Video Release",
    description: "",
    confirmationMessage: "Thank you. Your release has been received.",
    sections: [
      { id: "adv_rel_signers", title: "Release and signatures", description: ADVENTURER_PHOTO_RELEASE_TEXT, fields: [
        field("rel_signer", "signer_name", ADVENTURER_PARENT_GUARDIAN_NAME_LABEL, "TEXT", true),
        field("rel_signer_sig", "signer_signature", ADVENTURER_PARENT_GUARDIAN_SIGNATURE_LABEL, "TEXT", true),
        field("rel_signer_date", "signer_date", "Date", "DATE", true),
        field("rel_minor", "minor_name", "Name of minor", "TEXT", true),
        field("rel_minor_sig", "minor_signature", "Minor's typed signature", "TEXT", true),
        field("rel_minor_date", "minor_date", "Date", "DATE", true),
        field("rel_club", "club_name", "Club name", "TEXT", true),
        field("rel_director_email", "director_email", "Club director's email", "EMAIL", true, { helpText: "So the youth department knows which club this is for." }),
      ] },
    ],
  },
};

const adventurerAnnualRegistration: FormTemplate = {
  key: "adventurer_annual_registration",
  name: "Annual Adventurer Club Registration",
  description: "Each school year before October 1: the club, its leaders and assistants, and the member list (name, age, level, working on).",
  audience: "Information",
  definition: {
    title: "Annual Adventurer Club Registration",
    description: ADVENTURER_ANNUAL_INTRO,
    confirmationMessage: "Thank you. Your club's registration has been received.",
    sections: [
      { id: "adv_reg_club", title: "The club", description: "", fields: [
        field("reg_club", "club_name", "Club name", "TEXT", true),
        field("reg_church", "sponsoring_church", "Sponsoring church", "TEXT", true),
      ] },
      { id: "adv_reg_leader", title: "Leader", description: "", fields: [
        ...nameFields("leader", "Leader's name", true),
        field("reg_leader_address", "leader_address", "Address", "ADDRESS", false),
        field("reg_leader_phone", "leader_phone", "Phone", "PHONE", false),
        field("reg_leader_email", "leader_email", "Email", "EMAIL", true),
      ] },
      { id: "adv_reg_coleader", title: "Co-leader", description: "", fields: [
        ...nameFields("coleader", "Co-leader's name", false),
        field("reg_coleader_address", "coleader_address", "Address", "ADDRESS", false),
        field("reg_coleader_phone", "coleader_phone", "Phone", "PHONE", false),
        field("reg_coleader_email", "coleader_email", "Email", "EMAIL", false),
      ] },
      { id: "adv_reg_assistants", title: "Other assistants", description: "", fields: [
        field("reg_assistants", "other_assistants", "Other assistants", "LONG_TEXT", false, { helpText: "One person per line: name, address, email, phone." }),
      ] },
      { id: "adv_reg_members", title: "Club members", description: "", fields: [
        field("reg_members", "members", "Club members", "MEMBER_LIST", false, {
          helpText: "One row per member: name, age, level and what they are working on this year. Nothing else about a child is collected here.",
          options: [...ADVENTURER_LEVELS],
          memberColumns: [
            { key: "name", label: "Name", type: "TEXT", required: true },
            { key: "age", label: "Age", type: "NUMBER", required: true },
            { key: "level", label: "Adventurer level", type: "SELECT", required: true },
            { key: "working_on", label: "Working on this year", type: "TEXT", required: false },
          ],
        }),
      ] },
    ],
  },
};

// ---------------------------------------------------------------------------
// Spanish versions. Same structure and field keys as the English forms above; template keys end in `_es`. The wording is the
// conference's own Spanish forms (obvious typos and accents fixed); strings they do not have are plain translations. A fluent
// reader must check them before use.

const ADVENTURER_ANNUAL_INTRO_ES = "Debe ser completado y entregado a la oficina de la conferencia cada año escolar antes del 1 de Octubre por el líder aventurero. Este formulario registra a su club en la oficina de la conferencia para el año en curso, actualiza la información de contacto para los boletines, califica a su club para ser invitado a los eventos de Aventureros de toda la conferencia, y asegura que los participantes de Aventureros sean agregados al seguro de la conferencia.";
const ADVENTURER_PHOTO_RELEASE_TEXT_ES = "Por la presente concedo permiso y autorizo a la {organizationName} y sus Clubes de Aventureros afiliados el derecho irrevocable a utilizar, reproducir y publicar fotografías y vídeos tomados de mí y/o de los hijos menores de edad abajo firmantes, y nuestros nombres, para su uso para todos los fines, en cualquier forma y en cualquier medio de comunicación, incluyendo, sin limitación, publicaciones impresas, sitios web, y fines de divulgación, de cualquier manera o en cualquier medio. Entiendo que dichas fotografías y grabaciones de vídeo de mí pueden ser colocadas en el Internet. Libero a la {organizationName} y a sus Clubes de Aventureros afiliados de cualquier expectativa de confidencialidad para los menores de edad abajo firmantes y para mí mismo, y doy fe de que soy el padre o guardián legal de los niños listados abajo y que tengo la autoridad para consentir y permitir que la {organizationName} y sus Clubes de Aventureros afiliados utilicen sus fotografías, videos y nombres. Reconozco que, dado que la participación es voluntaria, ni los hijos menores ni yo recibiremos ninguna compensación económica. Estoy de acuerdo en que la participación en cualquier publicación y sitio web producido por la {organizationName} y sus Clubes de Aventureros afiliados no me confiere ningún derecho de propiedad y por la presente renuncio al derecho de aprobar el producto final. Libero a la {organizationName}, a sus Clubes de Aventureros afiliados, a sus contratistas y a sus empleados de toda responsabilidad por cualquier reclamo mío o de terceros en relación con mi participación o la participación de los niños menores de edad abajo firmantes. Estoy de acuerdo en que todos los retratos, imágenes, fotografías, grabaciones de vídeo y audio, y cualquier reproducción de los mismos, así como todas las placas, negativos, cintas de grabación y archivos digitales son y seguirán siendo propiedad de la {organizationName} y sus Clubes de Aventureros afiliados. Esta liberación es vinculante para mí y mis herederos, cesionarios y representantes personales.";

export const ADVENTURER_LEVELS_ES = ["Corderitos", "Castorcitos", "Abejitas Industriosas", "Rayitos de Sol", "Constructores", "Manos Ayudadoras"] as const;

export const ADVENTURER_YOUTH_CONTACT_ES = "{youthDepartmentContactLineEs}";

/** The staff note every Spanish template's description ends with. */
export const ADVENTURER_SPANISH_CHECK_NOTE = "The Spanish text needs a fluent reader's check before use.";

function spanishNameFields(prefix: string, group: string, required: boolean): RegistrationFormField[] {
  return [
    field(`${prefix}_first`, `${prefix}_first_name`, "Nombre", "TEXT", required, { group }),
    field(`${prefix}_last`, `${prefix}_last_name`, "Apellido", "TEXT", required, { group }),
  ];
}

const yesNoEs = ["Sí", "No"];
const signHere = "(escriba su nombre completo para firmar)";

const adventurerClubApplicationEs: FormTemplate = {
  key: "adventurer_club_application_es",
  name: "Adventurer Program Club Application (Español)",
  description: `Spanish version of the Adventurer Program Club Application. ${ADVENTURER_SPANISH_CHECK_NOTE}`,
  audience: "Information",
  definition: {
    title: "Solicitud del Club del Programa Aventurero",
    description: "Debe ser completado una sola vez por el Líder de Aventureros de un NUEVO CLUB, firmado por la junta directiva de la iglesia patrocinadora, y entregado a la oficina de la conferencia.",
    confirmationMessage: "Gracias por completar el formulario. Su respuesta ha sido registrada.",
    sections: [
      { id: "adv_app_club", title: "El club", description: ADVENTURER_YOUTH_CONTACT_ES, fields: [
        field("app_church", "sponsoring_church", "Iglesia patrocinadora", "TEXT", true),
        ...spanishNameFields("pastor", "El Pastor", true),
        ...spanishNameFields("leader", "Líder de Club de Aventureros elegido", true),
        field("app_address", "leader_address", "Dirección postal", "ADDRESS", true),
        field("app_email", "leader_email", "Dirección de correo electrónico", "EMAIL", true),
        field("app_phone", "leader_phone", "Teléfono", "PHONE", true),
      ] },
      { id: "adv_app_signatures", title: "Propósito y firmas de la junta directiva de la iglesia", description: ADVENTURER_PURPOSE_STATEMENT_ES, fields: [
        field("app_date", "application_date", "Fecha", "DATE", true),
        field("app_sig_pastor", "signature_church_pastor", `Pastor de la Iglesia ${signHere}`, "TEXT", true),
        field("app_sig_elder", "signature_head_elder", `Primer Anciano ${signHere}`, "TEXT", true),
        field("app_sig_clerk", "signature_church_clerk", `Secretario de la Iglesia ${signHere}`, "TEXT", true),
        field("app_sig_director", "signature_club_director", `Director del club ${signHere}`, "TEXT", true),
        ...[1, 2, 3, 4].map((n) => field(`app_sig_board_${n}`, `signature_board_member_${n}`, `Otro miembro de la Junta Directiva de la Iglesia ${n} ${signHere}`, "TEXT", false)),
      ] },
    ],
  },
};

const adventurerMonthlyReportEs: FormTemplate = {
  key: "adventurer_monthly_report_es",
  name: "Adventurer Monthly Report (Español)",
  description: `Spanish version of the Adventurer Monthly Report. ${ADVENTURER_SPANISH_CHECK_NOTE}`,
  audience: "Information",
  definition: {
    title: "Informe Mensual del Aventurero",
    description: "",
    confirmationMessage: "Gracias por completar el formulario. Su respuesta ha sido registrada.",
    sections: [
      { id: "adv_rep_director", title: "Director y club", description: "", fields: [
        ...spanishNameFields("director", "Nombre del Director", true),
        field("rep_club", "club_and_church_name", "Nombre del Club y Iglesia", "TEXT", true),
        field("rep_month", "reporting_month", "Mes", "SELECT", true, { options: ["Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre", "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio"] }),
        field("rep_phone", "director_phone", "Teléfono del director", "PHONE", false),
        field("rep_email", "director_email", "Correo electrónico del director", "EMAIL", true),
      ] },
      { id: "adv_rep_meeting", title: "Información de las reuniones regulares", description: "", fields: [
        field("rep_adventurers", "number_of_adventurers", "Número de Aventureros", "NUMBER", false, wholeNumber),
        field("rep_staff", "number_of_staff", "Número de personal", "NUMBER", false, wholeNumber),
        field("rep_time", "meeting_time", "Hora de la reunión", "TEXT", false),
        field("rep_day", "meeting_day", "Día de la reunión", "SELECT", false, { options: ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"] }),
      ] },
      { id: "adv_rep_classes", title: "¿Cuántos en cada clase?", description: "", fields: ADVENTURER_LEVELS.map((level, index) => (
        field(`rep_class_${level.toLowerCase().replaceAll(" ", "_")}`, `class_${level.toLowerCase().replaceAll(" ", "_")}`, ADVENTURER_LEVELS_ES[index]!, "NUMBER", false, wholeNumber)
      )) },
      { id: "adv_rep_points", title: "Puntos", description: "Anote los puntos que ganó su club. Aquí no se suma nada por usted.", fields: [
        field("rep_hours", "hours_in_meetings", "Número de horas en reuniones este mes", "NUMBER", false, { helpText: "Un punto por hora, máximo 4.", ageBounds: { minimumAge: 0, maximumAge: 4 } }),
        field("rep_class_work", "working_on_class_work", "¿Trabajando en clase este mes?", "RADIO", false, { options: yesNoEs, helpText: "Sí = un punto." }),
        field("rep_awards", "working_on_awards", "¿Trabajando en los parches este mes?", "RADIO", false, { options: yesNoEs, helpText: "Un punto por premio, máximo 3." }),
        field("rep_award_list", "awards_list", "Por favor, enumere los parches", "LONG_TEXT", true, { conditional: { fieldKey: "working_on_awards", operator: "EQUALS", value: "Sí" } }),
        field("rep_trips", "field_trips_or_activities", "Excursiones o actividades extraescolares", "LONG_TEXT", false, { helpText: "Descríbalas. Un punto posible." }),
        field("rep_child_activity", "child_family_activity", "¿Ha celebrado una actividad para niños y padres este mes?", "RADIO", false, { options: yesNoEs, helpText: "Sí = un punto." }),
        field("rep_family_network", "family_network_meeting", "¿Ha celebrado una reunión de la Red de Familias este mes?", "RADIO", false, { options: yesNoEs, helpText: "Sí = 2 puntos." }),
        field("rep_family_topics", "family_network_topics", "Por favor, enumere los temas", "LONG_TEXT", true, { conditional: { fieldKey: "family_network_meeting", operator: "EQUALS", value: "Sí" } }),
      ] },
      { id: "adv_rep_events", title: "Eventos y proyectos", description: "", fields: [
        field("rep_events", "events_held_or_attended", "Marque si su club celebró o participó en alguno de los siguientes eventos este mes", "MULTISELECT", false, {
          options: ["Inducción", "Investidura", "Día de la diversión", "Servicio de Bendición", "Sábado de Aventuras", "Día de los premios", "Conferencia Campamento de Aventureros", "Formación de liderazgo"],
          helpText: "Diez puntos cada uno.",
        }),
        field("rep_outreach", "outreach_projects", "¿Ha realizado su club algún proyecto de evangelización, extensión o servicio este mes?", "LONG_TEXT", false, { helpText: "Descríbalos. 3 puntos extra." }),
        field("rep_total", "total_points", "Total de puntos ganados este mes", "NUMBER", true, { helpText: "Por favor, sume el total de sus puntos de este mes.", ageBounds: { minimumAge: 0, maximumAge: 1000 } }),
      ] },
    ],
  },
};

const adventurerPhotoReleaseEs: FormTemplate = {
  key: "adventurer_photo_video_release_es",
  name: "Adventurer Club Photo and Video Release (Español)",
  description: `Spanish version of the Adventurer Club Photo and Video Release. ${ADVENTURER_SPANISH_CHECK_NOTE}`,
  audience: "Information",
  definition: {
    title: "Club de Aventureros: Formulario de Autorización de Foto y Vídeo",
    description: "",
    confirmationMessage: "Gracias por completar el formulario. Su respuesta ha sido registrada.",
    sections: [
      { id: "adv_rel_signers", title: "Autorización y firmas", description: ADVENTURER_PHOTO_RELEASE_TEXT_ES, fields: [
        field("rel_signer", "signer_name", "Nombre del padre/tutor", "TEXT", true),
        field("rel_signer_sig", "signer_signature", "Firma del padre/tutor", "TEXT", true),
        field("rel_signer_date", "signer_date", "Fecha", "DATE", true),
        field("rel_minor", "minor_name", "Nombre del menor", "TEXT", true),
        field("rel_minor_sig", "minor_signature", "Firma del menor", "TEXT", true),
        field("rel_minor_date", "minor_date", "Fecha", "DATE", true),
        field("rel_club", "club_name", "Nombre del club", "TEXT", true),
        field("rel_director_email", "director_email", "Correo electrónico del director del club", "EMAIL", true, { helpText: "Para que el Departamento de Juventud sepa de qué club se trata." }),
      ] },
    ],
  },
};

const adventurerAnnualRegistrationEs: FormTemplate = {
  key: "adventurer_annual_registration_es",
  name: "Annual Adventurer Club Registration (Español)",
  description: `Spanish version of the Annual Adventurer Club Registration. ${ADVENTURER_SPANISH_CHECK_NOTE}`,
  audience: "Information",
  definition: {
    title: "Inscripción Anual del Club Aventureros",
    description: ADVENTURER_ANNUAL_INTRO_ES,
    confirmationMessage: "Gracias por completar el formulario. Su respuesta ha sido registrada.",
    sections: [
      { id: "adv_reg_club", title: "El club", description: "", fields: [
        field("reg_club", "club_name", "Nombre del club", "TEXT", true),
        field("reg_church", "sponsoring_church", "Iglesia patrocinadora", "TEXT", true),
      ] },
      { id: "adv_reg_leader", title: "Director", description: "", fields: [
        ...spanishNameFields("leader", "Nombre del director", true),
        field("reg_leader_address", "leader_address", "Dirección del director", "ADDRESS", false),
        field("reg_leader_phone", "leader_phone", "Teléfono del director", "PHONE", false),
        field("reg_leader_email", "leader_email", "Correo electrónico del director", "EMAIL", true),
      ] },
      { id: "adv_reg_coleader", title: "Subdirector", description: "", fields: [
        ...spanishNameFields("coleader", "Nombre del Subdirector", false),
        field("reg_coleader_address", "coleader_address", "Dirección del Subdirector", "ADDRESS", false),
        field("reg_coleader_phone", "coleader_phone", "Teléfono del subdirector", "PHONE", false),
        field("reg_coleader_email", "coleader_email", "Correo electrónico del subdirector", "EMAIL", false),
      ] },
      { id: "adv_reg_assistants", title: "Otros asistentes", description: "", fields: [
        field("reg_assistants", "other_assistants", "Otros asistentes (complete su dirección y correo electrónico)", "LONG_TEXT", false, { helpText: "Una persona por línea: nombre, dirección, correo electrónico, teléfono." }),
      ] },
      { id: "adv_reg_members", title: "Aventureros", description: "", fields: [
        field("reg_members", "members", "Aventureros", "MEMBER_LIST", false, {
          helpText: "Una fila por aventurero: nombre, edad, nivel y en qué está trabajando este año. Aquí no se pide nada más sobre el niño.",
          options: [...ADVENTURER_LEVELS_ES],
          memberColumns: [
            { key: "name", label: "Nombre de aventurero", type: "TEXT", required: true },
            { key: "age", label: "Edad", type: "NUMBER", required: true },
            { key: "level", label: "Nivel de Aventurero", type: "SELECT", required: true },
            { key: "working_on", label: "Trabajando en este año", type: "TEXT", required: false },
          ],
        }),
      ] },
    ],
  },
};

export const adventurerInformationTemplates: FormTemplate[] = [
  adventurerClubApplication,
  adventurerMonthlyReport,
  adventurerPhotoRelease,
  adventurerAnnualRegistration,
  adventurerClubApplicationEs,
  adventurerMonthlyReportEs,
  adventurerPhotoReleaseEs,
  adventurerAnnualRegistrationEs,
];
