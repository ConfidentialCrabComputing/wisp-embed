import type { DetailedHTMLProps, HTMLAttributes } from "react";

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "wisp-widget": DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement> & { "data-wisp-widget"?: string };
    }
  }
}
