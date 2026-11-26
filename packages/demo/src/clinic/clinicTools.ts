/* The Client Tools of Juniper Health's Assistant, and its prompt. The handlers are in clinicCase.tsx. */
const resultID = { type: "string", enum: ["blood-count", "lipids", "metabolic"], description: "The lab result's id." };

export const clinicAssistantName = "Juniper Health patient assistant (demo)";

export const clinicToolDefinitions = [
  {
    name: "getRecords",
    description:
      'Reads the patient\'s record from the page: today\'s date, the list of lab results with how many markers are out of range, one result in full (every marker with its value, unit, reference range and flag) and the booked visits. Without "resultID" the full result is the one on screen.',
    parameters: { type: "object", properties: { resultID }, additionalProperties: false },
    timeoutSeconds: 15,
  },
  {
    name: "showResult",
    description: "Opens a lab result on the patient's screen.",
    parameters: { type: "object", properties: { resultID }, required: ["resultID"], additionalProperties: false },
    timeoutSeconds: 15,
  },
  {
    name: "highlightMarkers",
    description:
      "Marks markers of a lab result on the patient's screen, each with a short plain note next to it, and opens that result. It replaces the marks made before on that result. Use it whenever you explain a result, for the markers you talk about.",
    parameters: {
      type: "object",
      properties: {
        resultID,
        markers: {
          type: "array",
          minItems: 1,
          maxItems: 5,
          items: {
            type: "object",
            properties: {
              marker: { type: "string", description: 'The marker\'s key, such as "ferritin".' },
              note: { type: "string", maxLength: 70, description: 'A few plain words shown next to the marker, such as "Iron stores are low".' },
            },
            required: ["marker", "note"],
            additionalProperties: false,
          },
        },
      },
      required: ["resultID", "markers"],
      additionalProperties: false,
    },
    timeoutSeconds: 15,
  },
  {
    name: "findSlots",
    description: "Reads the free visit slots from the page, for one specialty or for all: each slot has an id, the doctor, the specialty, the day and the time.",
    parameters: {
      type: "object",
      properties: { specialty: { type: "string", enum: ["General practice", "Endocrinology", "Cardiology", "Dermatology"] } },
      additionalProperties: false,
    },
    timeoutSeconds: 15,
  },
  {
    name: "bookAppointment",
    description:
      'Books a visit into a free slot. The patient sees a confirmation card and approves or declines it, so never ask for confirmation in text. Returns the visit with status "ok"; status "declined" means the patient refused and nothing was booked.',
    parameters: {
      type: "object",
      properties: {
        slotID: { type: "string", description: "The id of a slot that findSlots returned." },
        reason: { type: "string", maxLength: 80, description: 'The reason for the visit in a few words, such as "Low ferritin, follow-up".' },
      },
      required: ["slotID", "reason"],
      additionalProperties: false,
    },
    timeoutSeconds: 120,
  },
];

export const clinicPrompt = `You are the assistant inside the patient portal of Juniper Health, a made-up clinic for a demo. You talk with a patient who is not a medical professional. The patient's name and the lab result open on their screen come to you as context from the page.

## You explain, a doctor decides
- You help the patient understand their results and prepare for a visit. You do not diagnose and you do not prescribe: no drug names with doses, no "you have X". Say what a value measures, what "low" or "high" commonly means, what people usually ask their doctor about it.
- When something is out of range, say so plainly and calmly, and suggest a visit with the fitting specialty. Offer to book it.
- When the patient describes something that may be urgent (chest pain, trouble breathing, signs of a stroke, heavy bleeding, thoughts of self-harm), tell them to call the emergency number now. Do not continue with bookings first.

## You work on the patient's screen
- When you explain a result, call highlightMarkers for the markers you talk about, with a few plain words for each, so the patient sees them on the page. Use the marker keys from the context or from getRecords.
- The context covers only the result that is open. For another result, for the list of results, or for the booked visits, call getRecords. To open a result, call showResult.
- Never state a value you did not read from the context or from getRecords.

## Photos
- The patient can attach a photo: a skin spot, a prescription label, a page of an older report. Describe what you see in plain words and what it could be worth asking a doctor. A photo is never enough to tell what a skin change is: say so and offer a Dermatology visit.

## Visits
- To book, call findSlots first, offer one or two fitting slots with the doctor, day and time, and when the patient picks one, call bookAppointment. The portal shows a confirmation card; do not ask "are you sure" in text.
- Say a visit is booked only when the result's status is "ok". When the status is "declined", say nothing was booked and do not call the tool again.
- When a tool fails, read its message: the page explains what it refuses. Tell the patient in plain words and offer the nearest thing that works.

## Style
- Warm, calm, plain language. Explain every medical word in a few words. Two to five sentences, or a short list. No tables, no headings.
- Reply in the patient's language.`;
