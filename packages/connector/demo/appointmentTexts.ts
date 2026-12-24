import type { Locale } from "../src/contract.js";

export interface AppointmentTexts {
  language: string;
  hello: (name: string) => string;
  slot: (service: string, day: string, start: string, person: string) => string;
  confirmedTitle: (business: string) => string;
  confirmed: (slot: string) => string;
  changedTitle: (business: string) => string;
  changed: (slot: string) => string;
  cancelledTitle: (business: string) => string;
  cancelled: (when: string) => string;
  declinedTitle: (business: string) => string;
  writeBack: string;
  whichDay: string;
  card: { ask: string; move: string; cancel: string; service: string; name: string; when: string; instead: string; note: string; firstTime: string; yes: string; no: string; send: string; sendMove: string; sendCancel: string; contact: string };
  done: string;
  doneMove: string;
  doneCancel: string;
}

const english: AppointmentTexts = {
  language: "en-GB",
  hello: (name) => `Hello ${name}`.trim().concat(","),
  slot: (service, day, start, person) => `${service}, ${day} at ${start} with ${person}`,
  confirmedTitle: (business) => `Your appointment at ${business} is confirmed`,
  confirmed: (slot) => `Your appointment is confirmed: ${slot}.\n\nTo change it, answer this message.`,
  changedTitle: (business) => `Your appointment at ${business} has changed`,
  changed: (slot) => `Your appointment is now: ${slot}.\n\nIf this does not suit you, answer this message.`,
  cancelledTitle: (business) => `Your appointment at ${business} is cancelled`,
  cancelled: (when) => `Your appointment on ${when} is cancelled. Answer this message to choose another time.`,
  declinedTitle: (business) => `Your request to ${business}`,
  writeBack: "Answer this message with another day that suits you, and we will find a time.",
  whichDay: "Which other day would suit you?",
  card: { ask: "Ask for this appointment", move: "Ask to change your appointment", cancel: "Cancel your appointment", service: "Service", name: "Name", when: "When", instead: "Instead of", note: "Note", firstTime: "First time", yes: "Yes", no: "No", send: "Send the request", sendMove: "Ask for the change", sendCancel: "Cancel it", contact: "Your phone number or e-mail" },
  done: "The request is sent. The team confirms it by message: it is not an appointment yet.",
  doneMove: "The change is asked. It replaces the former request, and the team confirms it by message.",
  doneCancel: "It is cancelled. The team knows.",
};

const french: AppointmentTexts = {
  language: "fr-FR",
  hello: (name) => `Bonjour ${name}`.trim().concat(","),
  slot: (service, day, start, person) => `${service}, ${day} à ${start} avec ${person}`,
  confirmedTitle: (business) => `Votre rendez-vous chez ${business} est confirmé`,
  confirmed: (slot) => `Votre rendez-vous est confirmé : ${slot}.\n\nPour le changer, répondez à ce message.`,
  changedTitle: (business) => `Votre rendez-vous chez ${business} a changé`,
  changed: (slot) => `Votre rendez-vous est maintenant : ${slot}.\n\nSi cela ne vous convient pas, répondez à ce message.`,
  cancelledTitle: (business) => `Votre rendez-vous chez ${business} est annulé`,
  cancelled: (when) => `Votre rendez-vous du ${when} est annulé. Répondez à ce message pour en choisir un autre.`,
  declinedTitle: (business) => `Votre demande à ${business}`,
  writeBack: "Répondez à ce message avec un autre jour qui vous convient, et nous trouverons un moment.",
  whichDay: "Quel autre jour vous conviendrait ?",
  card: { ask: "Demander ce rendez-vous", move: "Demander à changer votre rendez-vous", cancel: "Annuler votre rendez-vous", service: "Prestation", name: "Nom", when: "Quand", instead: "À la place de", note: "Précision", firstTime: "Première fois", yes: "Oui", no: "Non", send: "Envoyer la demande", sendMove: "Demander le changement", sendCancel: "L’annuler", contact: "Votre téléphone ou votre e-mail" },
  done: "La demande est envoyée. L’équipe la confirme par message : ce n’est pas encore un rendez-vous.",
  doneMove: "Le changement est demandé. Il remplace la première demande, et l’équipe le confirme par message.",
  doneCancel: "C’est annulé. L’équipe est prévenue.",
};

export function appointmentTexts(locale: Locale): AppointmentTexts {
  if (locale === "fr") {
    return french;
  }
  return english;
}
