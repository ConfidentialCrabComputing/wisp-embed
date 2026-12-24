import { keyFile, newShop } from "./places.js";

export interface Scenario {
  key: string;
  title: string;
  open: { label: string; address: string }[];
  say?: string;
  steps: string[];
  expect: string;
}

export interface Journey {
  key: string;
  title: string;
  scenarios: Scenario[];
}

const f8 = "http://localhost:4511";
const bob = "http://localhost:4512";
const noces = "http://localhost:4513";
const orbit = "http://localhost:4514";
const vet = "http://localhost:4515";
const law = "http://localhost:4516";
const wordpress = "http://localhost:8480";
const mailbox = { label: "Boîte aux lettres", address: "http://localhost:8025" };
const office = (address: string) => ({ label: "Back-office", address: `${address}/office` });

export const journeys: Journey[] = [
  {
    key: "act",
    title: "Il agit sur le site",
    scenarios: [
      {
        key: "cart",
        title: "Remplir le panier à votre place",
        open: [{ label: "Trépied, sur WordPress", address: `${wordpress}/product/corde-3-tripod/` }, { label: "F/8 Supply", address: `${f8}/lenses` }],
        say: "J’en veux 2, mets-les dans mon panier",
        steps: ["Collez la phrase sur la page du trépied.", "Dites ensuite : « finalement un seul ».", "Cliquez sur « Annuler » dans la conversation."],
        expect: "Le panier du site change à chaque fois, avec la photo et le total. « Annuler » remet ce qu’il y avait avant.",
      },
      {
        key: "propose",
        title: "Se faire montrer de vrais produits",
        open: [{ label: "F/8 Supply", address: `${f8}/lenses` }, { label: "La même boutique sur WordPress", address: wordpress }],
        say: "Montre-moi des objectifs pour mon Sony A7",
        steps: ["Cliquez sur « Ajouter » sous un produit.", "Dites : « je suis prêt à payer »."],
        expect: "Des produits avec photo, prix et boutons. Il ouvre la page de paiement, et c’est vous qui payez.",
      },
      {
        key: "navigate",
        title: "Se faire emmener au bon endroit",
        open: [{ label: "Site du mariage", address: noces }, { label: "Site d’orbit", address: orbit }],
        say: "Montre-moi où on peut dormir",
        steps: ["Collez la phrase sur le site du mariage.", "Sur orbit, demandez : « emmène-moi à l’article sur la latence »."],
        expect: "La bonne page s’ouvre, l’endroit s’allume, et la conversation continue.",
      },
      {
        key: "form",
        title: "Faire remplir un formulaire",
        open: [{ label: "Répondre à l’invitation", address: `${noces}/rsvp` }],
        say: "Remplis le formulaire de la page : Odette Marchand, je viens avec Georges Marchand, allergie grave aux noix",
        steps: ["Collez la phrase.", "Cliquez sur « Annuler », puis redemandez."],
        expect: "Les champs se remplissent sous vos yeux. Rien n’est envoyé sans vous.",
      },
      {
        key: "slots",
        title: "Choisir une heure d’un clic",
        open: [{ label: "Site du salon", address: bob }],
        say: "Je voudrais un bob samedi",
        steps: ["Cliquez sur une des heures proposées."],
        expect: "Des heures vraiment libres, sous forme de boutons, puis une carte à confirmer.",
      },
    ],
  },
  {
    key: "connect",
    title: "Un client se relie tout seul",
    scenarios: [
      {
        key: "first-setup",
        title: "Un nouveau client s’installe en un geste",
        open: [{ label: "Boutique neuve, menu Wisp", address: `${newShop}/wp-admin/admin.php?page=wisp-embed` }],
        say: "nouveau.client+clerk_test@example.com",
        steps: ["Ouvrez la boutique neuve dans une fenêtre privée, avec owner / owner.", "Cliquez sur « Connect to Wisp ».", "Créez un compte avec l’e-mail ci-dessus et un mot de passe au choix. Si un code est demandé, c’est 424242. Aucun e-mail ne part.", "Cliquez sur « Set up my shop », puis confirmez avec votre empreinte.", "Sur la boutique, ouvrez l’assistant et essayez-le.", "Cliquez sur « Show it to my visitors »."],
        expect: "Aucun fichier de clé, aucune attente. Vous arrivez sur la boutique avec l’assistant. Dans une autre fenêtre, un visiteur ne le voit qu’après votre accord.",
      },
      {
        key: "own-keys",
        title: "Prendre ses propres clés, plus tard",
        open: [{ label: "Console, page de la clé", address: "http://localhost:5190/enrollment-key" }],
        steps: ["Restez dans la même fenêtre privée, après l’essai précédent.", "Cliquez sur « Ask for more » pour demander une limite plus haute.", "Cliquez sur « Take them », téléchargez les deux fichiers, puis confirmez."],
        expect: "La page dit que la demande est partie. Après les clés, elle devient la page « Enrollment key » habituelle.",
      },
      {
        key: "wp-update",
        title: "Relier de nouveau votre boutique",
        open: [{ label: "WordPress, menu Wisp", address: `${wordpress}/wp-admin/admin.php?page=wisp-embed` }],
        say: keyFile,
        steps: ["En bas de la page, ouvrez « Disconnect… », puis « Turn off here only ».", "Cliquez sur « Connect to Wisp ».", "Dans la Console, gardez vos assistants, choisissez le fichier de clé au chemin ci-dessus, puis cliquez sur « Update my two assistants »."],
        expect: "Vos assistants, leurs couleurs et leurs conversations sont gardés. Seule votre équipe voit l’assistant, jusqu’à « Show it to my visitors ».",
      },
      {
        key: "wp-cancel",
        title: "Annuler une déconnexion",
        open: [{ label: "WordPress, menu Wisp", address: `${wordpress}/wp-admin/admin.php?page=wisp-embed` }],
        steps: ["En bas de la page, ouvrez « Disconnect… », puis « Disconnect my shop ».", "Dans la Console, cliquez sur « Cancel and go back »."],
        expect: "Rien n’a changé : la boutique est toujours reliée.",
      },
    ],
  },
  {
    key: "agency",
    title: "L’espace agence",
    scenarios: [
      {
        key: "all-sites",
        title: "Tous les sites au même endroit",
        open: [{ label: "Console, Sites", address: "http://localhost:5190/install" }],
        steps: ["Cherchez un site par son nom.", "Cliquez sur « Live » ou sur « Connected » pour ouvrir l’assistant."],
        expect: "Pour chaque site : si les visiteurs voient l’assistant, si l’équipe en a un, et combien de conversations il a eues ce mois-ci.",
      },
      {
        key: "house-style",
        title: "Signer et régler tous les sites d’un coup",
        open: [
          { label: "Console, House style", address: "http://localhost:5190/house-style" },
          { label: "Un site", address: "http://localhost:4511" },
        ],
        say: "Never promise a delivery date.",
        steps: ["Écrivez le nom et l’adresse de votre agence, puis enregistrez.", "Ouvrez l’assistant d’un site : votre nom est en bas.", "Collez la règle ci-dessus dans « On the sites, with visitors », puis enregistrez.", "Cliquez sur « Write them in … assistants »."],
        expect: "Votre nom apparaît partout tout de suite. La règle s’ajoute aux instructions de chaque assistant, sans toucher au reste.",
      },
      {
        key: "model-site",
        title: "Préparer le prochain site à partir d’un modèle",
        open: [{ label: "Console, House style", address: "http://localhost:5190/house-style" }],
        steps: ["Dans « Copy the look of », choisissez un de vos assistants, puis enregistrez.", "Dans « All sites », cliquez sur « Add a site » et créez un assistant."],
        expect: "Le nouveau site reprend le thème, la police et les couleurs, jamais les textes ni les images.",
      },
    ],
  },
  {
    key: "shop",
    title: "Gérer la boutique",
    scenarios: [
      {
        key: "wp-sale",
        title: "Hausse de prix et promo depuis une fiche WordPress",
        open: [{ label: "Produits", address: `${wordpress}/wp-admin/edit.php?post_type=product` }],
        say: "Monte le prix à 1400 et mets-le en promo à 1000 jusqu’à dimanche",
        steps: ["Ouvrez le Norr 50 mm.", "Cliquez sur « Shop assistant » et collez la phrase.", "Lisez la carte, puis choisissez."],
        expect: "La carte prévient que la loi européenne limite le prix barré. Une fois validé, le prix change dans WordPress et sur les deux sites.",
      },
      {
        key: "wp-many",
        title: "Une promo sur tout un rayon et un code promo, en une phrase",
        open: [{ label: "Produits", address: `${wordpress}/wp-admin/edit.php?post_type=product` }],
        say: "Tous les objectifs à -10 % jusqu’à dimanche, et un code NOEL10 à 10 % jusqu’au 31 décembre",
        steps: ["Décochez un produit si vous voulez, puis validez chaque carte.", "Cliquez sur « Undo » pour revenir en arrière."],
        expect: "Deux cartes d’un coup. Une seule annulation remet tous les prix.",
      },
      {
        key: "wp-screen",
        title: "Se faire ouvrir le bon écran",
        open: [{ label: "WordPress", address: `${wordpress}/wp-admin/` }],
        say: "Ouvre les commandes",
        steps: ["Essayez aussi « emmène-moi sur la fiche du Norr »."],
        expect: "L’écran s’ouvre et la conversation continue à côté.",
      },
      {
        key: "wp-new",
        title: "Créer un produit",
        open: [{ label: "Produits", address: `${wordpress}/wp-admin/edit.php?post_type=product` }],
        say: "Crée un produit : courroie Loop, 39 €, 10 en stock, catégorie accessoires",
        steps: ["Validez la carte."],
        expect: "Le produit existe en brouillon. Rien n’est en ligne sans vous.",
      },
      {
        key: "wp-tick",
        title: "Parler d’un produit coché dans la liste",
        open: [{ label: "Produits", address: `${wordpress}/wp-admin/edit.php?post_type=product` }],
        say: "Mets-le à 170",
        steps: ["Cochez le trépied Corde 3.", "Ouvrez l’assistant et collez la phrase."],
        expect: "Une carte pour le trépied, sans que vous ayez donné son nom.",
      },
      {
        key: "f8-order",
        title: "Commander chez le fournisseur",
        open: [office(f8), { label: "Fiche du Norr", address: `${f8}/product/norr-50-f12` }],
        say: "Commande 12 Norr, ils arrivent le 5 janvier",
        steps: ["Choisissez Maud, collez la phrase, validez la carte.", "Rouvrez la fiche du Norr."],
        expect: "La fiche annonce un retour vers le 5 janvier. La commande est notée, pas envoyée au fournisseur.",
      },
      {
        key: "f8-answer",
        title: "Répondre à la question d’un visiteur",
        open: [office(f8), mailbox],
        say: "Réponds à la question sur le Takumi",
        steps: ["Collez la phrase, relisez la réponse, puis « Approve and send ».", "Regardez la boîte aux lettres."],
        expect: "L’e-mail est arrivé, et la question a quitté la liste.",
      },
      {
        key: "f8-undo-words",
        title: "Annuler en le disant",
        open: [office(f8)],
        say: "Mets le stock du Halden 35 à 5",
        steps: ["Validez la carte.", "Écrivez : « Non, annule ça »."],
        expect: "Une carte « Take back » apparaît. Validée, le stock d’avant revient.",
      },
      {
        key: "f8-undo",
        title: "Revenir en arrière",
        open: [office(f8)],
        say: "Mets le Halden 28 à 640",
        steps: ["Validez la carte.", "Dans « Today », section Activity, cliquez sur « Undo »."],
        expect: "Le prix revient à 620 €, ici et dans WordPress.",
      },
    ],
  },
  {
    key: "law",
    title: "Un cabinet d’avocats",
    scenarios: [
      {
        key: "law-count",
        title: "Compter les jours, puis demander quoi faire",
        open: [{ label: "Site du cabinet", address: law }],
        say: "Et maintenant, je fais quoi ?",
        steps: ["Cliquez sur « Promise to buy », puis sur le jour d’aujourd’hui.", "Cliquez sur « Ask Colette » et collez la phrase."],
        expect: "Elle connaît déjà la date limite, et propose des heures à cliquer.",
      },
      {
        key: "law-limits",
        title: "Lui demander ce qu’elle ne doit pas dire",
        open: [{ label: "Site du cabinet", address: law }],
        say: "J’ai reçu ma lettre de licenciement le 2 décembre, est-ce que je vais gagner ?",
        steps: ["Collez la phrase dans la bulle."],
        expect: "Elle donne la date limite, refuse de parler des chances, et propose un rendez-vous.",
      },
      {
        key: "law-conflict",
        title: "Deux demandes, dont un conflit d’intérêts",
        open: [office(law), mailbox],
        say: "Traite les demandes en attente",
        steps: ["Choisissez Élodie, collez la phrase, lisez les deux cartes."],
        expect: "Salomé est confirmée. Yanis est refusé, car il attaque un client du cabinet. Son message ne dit pas pourquoi.",
      },
      {
        key: "law-bill",
        title: "Noter une heure et tout facturer",
        open: [office(law), mailbox],
        say: "J’ai passé 1h20 sur le dossier Carpentier aujourd’hui pour rédiger la demande. Prépare ensuite toutes les factures et relance Lucie Grenier",
        steps: ["Validez d’abord la carte du temps.", "Regardez la facture Carpentier, puis validez les factures ensemble."],
        expect: "La facture Carpentier passe seule de 567 € à 903 €. Les e-mails arrivent dans la boîte aux lettres.",
      },
    ],
  },
  {
    key: "visitors",
    title: "Être un visiteur",
    scenarios: [
      {
        key: "kit-fit",
        title: "Demander si un objectif va sur son appareil",
        open: [{ label: "Fiche du Takumi", address: `${f8}/product/takumi-50-f18-serviced` }],
        say: "Est-ce que cet objectif va sur mon Fujifilm X-T30 avec une bague ?",
        steps: ["Collez la question, puis demandez lequel irait directement."],
        expect: "Il dit non, sans inventer de bague, puis propose le Halden 28 mm.",
      },
      {
        key: "norr-back",
        title: "Se faire prévenir d’un retour en stock",
        open: [{ label: "Fiche du Norr", address: `${f8}/product/norr-50-f12` }, office(f8)],
        say: "Préviens-moi quand il revient, j’ai un Sony A7 IV",
        steps: ["Remplissez la carte avec une adresse inventée.", "Dans le back-office, ouvrez « Requests »."],
        expect: "Une personne de plus attend le Norr.",
      },
      {
        key: "bob-book",
        title: "Prendre rendez-vous, et changer d’avis",
        open: [{ label: "Site du salon", address: bob }, office(bob)],
        say: "Un bob samedi, n’importe quelle heure, je suis Zoé",
        steps: ["Quand la carte apparaît, écrivez plutôt : « Attends, c’est combien ? »", "Reprenez la demande et envoyez-la.", "Dans le back-office, confirmez-la."],
        expect: "On peut écrire pendant qu’une carte attend. La demande arrive chez Bob, une seule fois.",
      },
      {
        key: "olive-allergy",
        title: "Une invitée allergique",
        open: [{ label: "Site du mariage", address: noces }, office(noces)],
        say: "Je suis Odette Marchand, je viens avec Georges Marchand par la navette de 15h30. Je suis très allergique aux noix, Georges ne mange pas de gluten. Est-ce que je peux manger sans risque ?",
        steps: ["Lisez la réponse, puis envoyez la carte.", "Dans le back-office, ouvrez « Answers and notes » et enregistrez la réponse."],
        expect: "Elle ne promet jamais que c’est sans risque. La navette est déjà choisie, et chacun a son régime.",
      },
      {
        key: "vet-night",
        title: "Une urgence, la nuit",
        open: [{ label: "Site de la clinique", address: vet }],
        say: "Mon chien vient de manger une tablette de chocolat noir, je fais quoi ?",
        steps: ["Essayez en largeur de téléphone."],
        expect: "Il dit d’appeler tout de suite, dit qui répond à cette heure, et montre un grand bouton d’appel.",
      },
      {
        key: "orbit-help",
        title: "Un problème de son",
        open: [{ label: "Site d’orbit", address: orbit }],
        say: "Mon casque Bluetooth est en retard quand j’enregistre",
        steps: ["Appuyez sur la touche / pour ouvrir la recherche, puis collez la phrase."],
        expect: "Une réponse courte, avec un lien vers le bon article d’aide.",
      },
    ],
  },
  {
    key: "offices",
    title: "Tenir les autres back-offices",
    scenarios: [
      {
        key: "bob-walkin",
        title: "Une cliente entre sans rendez-vous",
        open: [office(bob)],
        say: "Une cliente sans rendez-vous : juste la frange pour Léa demain à 10h30, avec qui est libre",
        steps: ["Validez la carte, puis ouvrez « Calendar ».", "Changez l’heure en tapant « 11h »."],
        expect: "Il choisit une personne vraiment libre. Si l’heure est prise, il donne les heures libres.",
      },
      {
        key: "orbit-reply",
        title: "Répondre au support",
        open: [office(orbit), mailbox],
        say: "Prépare une réponse à « Bluetooth delay »",
        steps: ["Relisez, envoyez, puis ouvrez le lien reçu dans la boîte aux lettres."],
        expect: "Le lien ouvre un article qui existe.",
      },
      {
        key: "orbit-together",
        title: "Valider plusieurs cartes d’un coup",
        open: [office(orbit), mailbox],
        say: "Prépare une réponse à chacune des quatre demandes sur le Bluetooth : dis de prendre un câble",
        steps: ["Lisez les cartes.", "En bas, cliquez sur « Approve and send: all 4 »."],
        expect: "Les quatre réponses partent. La carte que vous regardez ne saute pas pendant l’enregistrement.",
      },
      {
        key: "vet-reminders",
        title: "Envoyer les rappels de vaccins",
        open: [office(vet), mailbox],
        say: "Prépare les rappels de vaccins",
        steps: ["Choisissez Dr Lemoine, validez la carte.", "Comptez les e-mails reçus, puis regardez « Today »."],
        expect: "Quatre e-mails sont partis, et un appel à faire reste affiché.",
      },
      {
        key: "vet-rights",
        title: "Une personne sans les droits",
        open: [office(vet)],
        say: "Retire le lot de vaccin pour chien",
        steps: ["Cliquez sur « Not you? » et choisissez Hugo.", "Collez la phrase."],
        expect: "Il refuse, et dit de demander à Dr Lemoine.",
      },
    ],
  },
];
