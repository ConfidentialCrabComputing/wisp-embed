/*
 * The pictures of the cases on the main page, exported from the design at 2x.
 * A slide is the product at 920 by 575; a preview is the crop a case card shows.
 * When a case's page changes, export both again.
 */
import previewClinic from "./assets/preview-clinic.png";
import previewExchange from "./assets/preview-exchange.png";
import previewHr from "./assets/preview-hr.png";
import previewRobot from "./assets/preview-robot.png";
import previewTallyfox from "./assets/preview-tallyfox.png";
import slideClinic from "./assets/slide-clinic.png";
import slideExchange from "./assets/slide-exchange.png";
import slideHr from "./assets/slide-hr.png";
import slideRobot from "./assets/slide-robot.png";
import slideTallyfox from "./assets/slide-tallyfox.png";

export interface Shot {
  /** The case's name in the slider's tabs. */
  tab: string;
  slide: string;
  preview: string;
  /** Where "You ask", "Private brain" and "Your page does it" sit: left and top in the slide's 920 by 575. */
  callouts: [number, number][];
}

export const calloutLabels = ["You ask", "Private brain", "Your page does it"];

export const shots: Record<string, Shot | undefined> = {
  exchange: {
    tab: "Trading terminal",
    slide: slideExchange,
    preview: previewExchange,
    callouts: [
      [906, 136],
      [890, 44],
      [-136, 116],
    ],
  },
  clinic: {
    tab: "Patient portal",
    slide: slideClinic,
    preview: previewClinic,
    callouts: [
      [906, 519],
      [890, 2],
      [-136, 222],
    ],
  },
  hr: {
    tab: "Employee portal",
    slide: slideHr,
    preview: previewHr,
    callouts: [
      [906, 519],
      [890, 51],
      [-136, 222],
    ],
  },
  tallyfox: {
    tab: "Invoicing app",
    slide: slideTallyfox,
    preview: previewTallyfox,
    callouts: [
      [906, 525],
      [890, 479],
      [-136, 213],
    ],
  },
  robot: {
    tab: "No chat UI",
    slide: slideRobot,
    preview: previewRobot,
    callouts: [
      [-76, 493],
      [890, 222],
      [890, 128],
    ],
  },
};
