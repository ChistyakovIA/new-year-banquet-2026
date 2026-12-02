import { servingPhase, tableMenuStages } from "./serving-plan.js?v=snacks-and-budget";

const currency = new Intl.NumberFormat("ru-RU",{style:"currency",currency:"RUB",maximumFractionDigits:2});
const money = cents => currency.format(cents/100);
const sum = rows => rows.reduce((total,value) => total + (value ?? 0),0);
const cost = row => row.price_cents == null || row.quantity == null ? null : row.price_cents * row.quantity;
const phaseLabels = Object.fromEntries(tableMenuStages.map(([phase,,label]) => [phase,label]));
const normalize = value => String(value).toLocaleLowerCase("ru-RU").replaceAll("ё","е").trim();

export function guestBreakdown(snapshot, personalEntries, sharedSplit) {
  return snapshot.plan.seats.map((id,index) => {
    const guest = snapshot.guests.find(person => person.id === id);
    const table = index < 9 ? 1 : 2;
    const seated = table === 1 ? snapshot.plan.seats.slice(0,9) : snapshot.plan.seats.slice(9);
    const personal = personalEntries(id);
    const shared = snapshot.table_menu.rows.filter(row => row.table === table &&
      (row.kind === "food" || row.guest_ids?.includes(id))).map(row => ({
      ...row, share:sharedSplit(row,seated).get(id) ?? null
    }));
    const extras = (snapshot.extra_orders ?? []).filter(row => row.guest_id === id);
    const funding = snapshot.funding?.records?.find(row => row.guest_id === id);
    const paid = funding?.amount == null ? null : funding.amount * 100;
    const personalCents = sum(personal.map(cost));
    const sharedCents = sum(shared.filter(row => row.kind === "food").map(row => row.share));
    const alcoholCents = sum(shared.filter(row => row.kind === "alcohol").map(row => row.share));
    const extraCents = sum(extras.map(cost));
    const orderStatus = !personal.length ? "Нет заказа" :
      personal.every(row => row.confirmed === true) ? "Подтверждён" : "Ждёт подтверждения";
    const unknown = personal.filter(row => cost(row) == null).length + shared.filter(row => row.share == null).length;
    const hasHot = personal.some(row => servingPhase(row) === "hot");
    return {id,guest,table,seat:index+1,personal,shared,extras,paid,funding,personalCents,sharedCents,alcoholCents,extraCents,
      total:personalCents+sharedCents+alcoholCents,unknown,orderStatus,hasHot};
  });
}

export function installGuestAnalytics({get,element,personalEntries,sharedSplit,describeWish,drinkGroups}) {
  let snapshot, selected = null;
  const search = get("analytics-search");
  const place = get("analytics-table-filter");
  const filter = get("analytics-status-filter");
  const body = get("analytics-rows");
  const detail = get("analytics-detail");

  function list(title, rows) {
    const section = element("section",null,"analytics-detail-group");
    section.append(element("h4",title));
    if (!rows.length) {
      section.append(element("p","Позиций нет.","muted"));
      return section;
    }
    const items = element("ul");
    for (const row of rows) items.append(element("li",row));
    section.append(items);
    return section;
  }

  function line(row, cents) {
    return row.name + (row.quantity != null ? " × " + row.quantity : "") + " · " +
      (cents == null ? "сумма уточняется" : money(cents));
  }

  function inspect(record, focus = false) {
    detail.hidden = !record;
    detail.replaceChildren();
    if (!record) return;
    const {id,guest,seat,table,personal,shared,extras,paid,total,extraCents,funding} = record;
    const title = element("h3",guest.name + " · стол " + table + ", место " + seat);
    title.tabIndex = -1;
    const prefs = snapshot.wishes?.find(row => row.guest_id === id);
    const method = funding?.method === "cash" ? "наличными" : funding?.method === "transfer" ? "переводом" : "";
    detail.append(title,element("p","Взнос " + (paid == null ? "уточняется" : money(paid)) +
      (method ? " " + method : "") + " · в смете " + money(total) +
      " · дозаказ отдельно " + money(extraCents)));
    if (drinkGroups[guest.drink_group]) detail.append(element("p",drinkGroups[guest.drink_group],"muted"));
    const groups = element("div",null,"analytics-details-grid");
    const profiles = [[3,"Салаты"],[4,"Горячее"],[5,"Напитки"],[6,"Ограничения"]].flatMap(([index,label]) =>
      guest.profile?.[index] ? [label + " · " + guest.profile[index]] : []);
    const guestNote = snapshot.table_menu.notes?.guests?.[id];
    groups.append(list("Личные позиции",personal.map(row => phaseLabels[servingPhase(row)] + " · " + line(row,cost(row)))),
      list("Доли по столу",shared.map(row => row.name + " · " + (row.share == null ? "доля уточняется" : money(row.share)))),
      list("Дозаказы",extras.map(row => line(row,cost(row)))),
      list("Пожелания и ограничения",[...new Set([...profiles,...(prefs ? describeWish(prefs) : []), ...(guestNote ? [guestNote] : [])])]));
    detail.append(groups);
    if (focus) {
      title.focus({preventScroll:true});
      detail.scrollIntoView({block:"start"});
    }
  }

  function draw() {
    const summary = get("analytics-summary");
    const tables = get("analytics-tables");
    if (!snapshot?.admin || !snapshot.table_menu) {
      summary.replaceChildren();
      tables.replaceChildren();
      body.replaceChildren();
      inspect(null);
      return;
    }
    const records = guestBreakdown(snapshot,personalEntries,sharedSplit);
    const total = sum(records.map(row => row.total));
    const paid = sum(records.map(row => row.paid));
    const metrics = [
      ["Взносы",money(paid),records.filter(row => row.paid > 0).length + " из " + records.length + " гостей"],
      ["Известная смета",money(total),"Из бюджета 45 000 ₽, дозаказы отдельно"],
      [total <= 4500000 ? "Остаток бюджета" : "Превышение",money(Math.abs(4500000-total)),"Без позиций с неизвестной стоимостью и сервиса"],
      ["Подтверждено",records.filter(row => row.orderStatus === "Подтверждён").length + " из " + records.length,
        "Основное горячее у " + records.filter(row => row.hasHot).length + " гостей"]
    ];
    summary.replaceChildren(...metrics.map(([label,value,caption]) => {
      const card = element("div",null,"overview-fact");
      card.append(element("span",label),element("strong",value),element("small",caption,"muted"));
      return card;
    }));
    tables.replaceChildren(...[1,2].map(number => {
      const rows = records.filter(row => row.table === number);
      const totalForTable = sum(rows.map(row => row.total));
      const card = element("article",null,"analytics-table-card");
      const bar = element("meter");
      bar.min = 0;
      bar.max = Math.max(total,1);
      bar.value = totalForTable;
      bar.setAttribute("aria-label","Доля стола " + number + " в смете");
      card.append(element("h3","Стол " + number + " · " + rows.length + " гостей"),element("strong",money(totalForTable)),bar,
        element("p","Горячее: " + rows.filter(row => row.hasHot).length + " из " + rows.length +
          " · не все цены известны у " + rows.filter(row => row.unknown).length + " гостей"));
      return card;
    }));
    const keyword = normalize(search.value);
    const visible = records.filter(row => (!place.value || row.table === Number(place.value))
      && (!keyword || normalize(row.guest.profile?.[0] ?? row.guest.name).includes(keyword) || String(row.seat) === keyword)
      && (filter.value === "pending" ? row.orderStatus !== "Подтверждён" :
        filter.value === "unpriced" ? row.unknown > 0 : filter.value === "missing-hot" ? !row.hasHot : true));
    body.replaceChildren(...visible.map(row => {
      const tr = element("tr");
      const cell = element("th");
      cell.scope = "row";
      const open = element("button",row.guest.name);
      open.type = "button";
      open.setAttribute("aria-controls","analytics-detail");
      open.addEventListener("click",() => { selected = row.id; inspect(row,true); });
      cell.append(open);
      tr.append(cell);
      const values = [row.table + " / " + row.seat, row.orderStatus,
        row.paid == null ? "—" : money(row.paid),money(row.personalCents),money(row.sharedCents),money(row.alcoholCents),
        money(row.total) + (row.unknown ? " + уточнить" : ""),money(row.extraCents)];
      for (const value of values) tr.append(element("td",value));
      return tr;
    }));
    get("analytics-result-count").textContent = "Показано " + visible.length + " из " + records.length + ".";
    inspect(visible.find(row => row.id === selected));
  }

  search.addEventListener("input",draw);
  place.addEventListener("change",draw);
  filter.addEventListener("change",draw);
  return {render(data) {
    if (!data?.admin || snapshot?.member !== data.member) {
      selected = null;
      search.value = place.value = filter.value = "";
    }
    snapshot = data?.admin ? data : null;
    draw();
  }};
}
