import { voices } from "./phrases.js";
import type { Voice } from "./phrases.js";

export const extraModel = "eleven_v3";

export const extraLanguages = ["pl", "tr", "vi"] as const;

export type ExtraLanguage = (typeof extraLanguages)[number];

export interface ExtraSpec {
  clipID: string;
  language: ExtraLanguage;
  voice: Voice;
  voiceID: string;
  text: string;
  reference: string;
  tags: string[];
}

const pool: Voice[] = ["laura", "brian", "lily", "will"];

function phrases(language: ExtraLanguage, texts: [string, string[], string?][]): ExtraSpec[] {
  return texts.flatMap(([text, tags, reference], index) =>
    [0, 1].map((take) => {
      const voice = pool[(index * 2 + take) % pool.length] ?? "laura";
      return { clipID: `${language}-${index + 1}-${voice}`, language, voice, voiceID: voices[voice], text, reference: reference ?? text, tags };
    }),
  );
}

export const extraSpecs: ExtraSpec[] = [
  ...phrases("pl", [
    ["Utwórz link do płatności dla Northwind Bakery na 450 euro.", ["entity", "amount"], "Utwórz link do płatności dla Northwind Bakery na {450 euro|€450|450 €}."],
    ["Ile zwróciliśmy w zeszłym tygodniu?", ["question"]],
    ["Wyślij dziś fakturę do Kestrel Logistics.", ["entity"]],
    ["Zaproś Annę Kowalską do panelu z rolą finansową.", ["entity", "accent"]],
    ["Utwórz kupon z rabatem 20 procent na 3 miesiące.", ["amount"], "Utwórz kupon z rabatem {20 procent|20%|dwadzieścia procent} na {3|trzy} miesiące."],
    ["Pokaż mi nieudane płatności z wczoraj.", ["question"]],
    ["Wstrzymaj subskrypcję Blue Heron Studio.", ["entity"]],
    ["Jakie jest nasze dostępne saldo w tej chwili?", ["question"]],
    ["Zwróć ostatnią płatność od Northwind Bakery.", ["entity"]],
    ["Wyeksportuj wszystkie faktury z października do arkusza kalkulacyjnego.", ["question"]],
  ]),
  ...phrases("tr", [
    ["Northwind Bakery için 450 euroluk bir ödeme bağlantısı oluştur.", ["entity", "amount"], "Northwind Bakery için {450 euroluk|450 euro luk|€450 lik} bir ödeme bağlantısı oluştur."],
    ["Geçen hafta ne kadar iade ettik?", ["question"]],
    ["Faturayı bugün Kestrel Logistics'e gönder.", ["entity"]],
    ["Ayşe Yılmaz'ı finans rolüyle panele davet et.", ["entity", "accent"]],
    ["Üç ay boyunca yüzde 20 indirimli bir kupon oluştur.", ["amount"], "{Üç|3} ay boyunca {yüzde 20|%20|yüzde yirmi} indirimli bir kupon oluştur."],
    ["Dünkü başarısız ödemeleri göster.", ["question"]],
    ["Blue Heron Studio aboneliğini duraklat.", ["entity"]],
    ["Şu anda kullanılabilir bakiyemiz ne kadar?", ["question"]],
    ["Northwind Bakery'nin son ödemesini iade et.", ["entity"]],
    ["Ekim ayındaki tüm faturaları elektronik tablo olarak dışa aktar.", ["question"]],
  ]),
  ...phrases("vi", [
    ["Tạo liên kết thanh toán 450 euro cho Northwind Bakery.", ["entity", "amount"], "Tạo liên kết thanh toán {450 euro|€450|450 €} cho Northwind Bakery."],
    ["Tuần trước chúng ta đã hoàn tiền bao nhiêu?", ["question"]],
    ["Gửi hóa đơn cho Kestrel Logistics hôm nay.", ["entity"], "Gửi {hóa đơn|hoá đơn} cho Kestrel Logistics hôm nay."],
    ["Mời Nguyễn Thu Hà vào bảng điều khiển với vai trò tài chính.", ["entity", "accent"]],
    ["Tạo phiếu giảm giá 20 phần trăm trong 3 tháng.", ["amount"], "Tạo phiếu giảm giá {20 phần trăm|20%|hai mươi phần trăm} trong {3|ba} tháng."],
    ["Cho tôi xem các khoản thanh toán thất bại hôm qua.", ["question"]],
    ["Tạm dừng gói đăng ký của Blue Heron Studio.", ["entity"]],
    ["Số dư khả dụng hiện tại của chúng ta là bao nhiêu?", ["question"]],
    ["Hoàn tiền khoản thanh toán cuối cùng của Northwind Bakery.", ["entity"]],
    ["Xuất tất cả hóa đơn tháng Mười dưới dạng bảng tính.", ["question"], "Xuất tất cả {hóa đơn|hoá đơn} {tháng Mười|tháng 10} dưới dạng bảng tính."],
  ]),
];

export const extraSampleRate = 16000;

export function synthesisTool(spec: ExtraSpec): string {
  return `ElevenLabs ${extraModel} voice ${spec.voice}, PCM16 mono ${extraSampleRate} Hz`;
}

export interface SynthesizedClip {
  clipID: string;
  reference: string;
  voiceID?: string;
  spokenText?: string;
  provenance: { tool: string };
}

/*
 * Names the clips of a previous synthesis whose recipe differs from the
 * current specs: reference, model, voice, sample rate, and the voice ID and
 * spoken text when the previous manifest recorded them.
 */
export function changedClipIDs(previous: SynthesizedClip[], specs: ExtraSpec[]): string[] {
  const byID = new Map(previous.map((clip) => [clip.clipID, clip]));
  return specs
    .filter((spec) => {
      const clip = byID.get(spec.clipID);
      if (!clip) {
        return false;
      }
      const sameVoiceID = clip.voiceID === undefined || clip.voiceID === spec.voiceID;
      const sameText = clip.spokenText === undefined || clip.spokenText === spec.text;
      return clip.reference !== spec.reference || clip.provenance.tool !== synthesisTool(spec) || !sameVoiceID || !sameText;
    })
    .map((spec) => spec.clipID);
}
