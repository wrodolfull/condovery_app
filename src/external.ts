import { Linking } from "react-native";
export async function openWhatsApp(value: string) {
  const u = new URL(value);
  if (
    u.protocol !== "https:" ||
    u.hostname !== "wa.me" ||
    u.username ||
    u.password ||
    u.port ||
    !/^\/\d{10,15}$/.test(u.pathname)
  )
    throw new Error("Link do pedido inválido.");
  const phone = u.pathname.slice(1);
  const text = u.searchParams.get("text") ?? "";
  const encoded = encodeURIComponent(text);
  try {
    await Linking.openURL("whatsapp://send?phone=" + phone + "&text=" + encoded);
  } catch {
    await Linking.openURL("https://wa.me/" + phone + (text ? "?text=" + encoded : ""));
  }
}
export async function openWeb(value: string) {
  const u = new URL(value);
  const allowedProtocols = typeof __DEV__ !== "undefined" && __DEV__
    ? ["https:", "http:"]
    : ["https:"];
  if (!allowedProtocols.includes(u.protocol) || u.username || u.password)
    throw new Error("Link inválido.");
  await Linking.openURL(u.toString());
}
