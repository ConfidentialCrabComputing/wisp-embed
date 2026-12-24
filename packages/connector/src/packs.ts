import type { StarterPack } from "./pack.js";
import { clinicPack } from "./packs/clinic.js";
import { lawFirmPack } from "./packs/lawFirm.js";
import { salonPack } from "./packs/salon.js";
import { shopPack } from "./packs/shop.js";
import { softwarePack } from "./packs/software.js";
import { weddingPack } from "./packs/wedding.js";
import { wooCommercePack } from "./packs/woocommerce.js";

const packs: StarterPack[] = [wooCommercePack, shopPack, salonPack, weddingPack, softwarePack, clinicPack, lawFirmPack];

export function packOf(key: string): StarterPack | undefined {
  return packs.find((pack) => pack.key === key);
}
