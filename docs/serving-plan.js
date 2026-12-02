export const tableMenuStages = [
  ["welcome", "18:00–19:00", "Общие закуски и холодные напитки"],
  ["salad", "19:00–19:45", "Салаты и заказанные супы"],
  ["hot", "20:00–20:45", "Горячее для обоих столов"],
  ["tea", "22:30–23:00", "Тёплые напитки и десерты"]
];

export function servingPhase(row) {
  const warmName = /глинтвейн|улун|сенча|ассам|латте|капучино|американо|эспрессо|(?:^|\s)(?:чай|кофе)(?:\s|$)/i;
  if (!/холодн|айс/i.test(row.name ?? "") && (row.stage === "tea" || warmName.test(row.name ?? ""))) return "tea";
  if (row.stage === "salad" || row.stage === "soup") return "salad";
  return row.stage === "hot" ? "hot" : "welcome";
}

export function servingZone(row) {
  if (row.kind === "alcohol") return "alcohol";
  if (row.category === "dessert") return "food";
  if (row.category === "drink" || row.stage === "drink" || row.stage === "tea" || servingPhase(row) === "tea") return "drink";
  return "food";
}
