const cents = row => row.price_cents == null || row.quantity == null ? null : row.price_cents * row.quantity;
const money = new Intl.NumberFormat("ru-RU", { style:"currency",currency:"RUB",minimumFractionDigits:0,maximumFractionDigits:2 });
const seatsFor = (plan, table) => table === 1 ? plan.seats.slice(0,9) : plan.seats.slice(9);
const dishKey = name => name?.toLocaleLowerCase("ru-RU").replaceAll("ё","е").trim();

export function orderSource(row, wish) {
  if (row.source === "guest" || row.source === "menu_variant") return row.source;
  const requested = [wish?.salad, wish?.hot, wish?.details?.food?.salad?.name, wish?.details?.food?.main?.name,
    ...(wish?.details?.items ?? []).map(item => item.volume ? item.name + " · " + item.volume + " мл" : item.name)];
  return requested.some(name => name && dishKey(name) === dishKey(row.name)) ? "guest" : null;
}

export function installServiceBoard({ get, element, photoFor, personalEntries, tableMenuStages, sharedSplit, servingPhase:stageOf }) {
  const stages = [["welcome","К 18:00","Стол накрыт"], ...tableMenuStages.slice(1)];
  let data, table = 1, activeStage = "welcome", guestId = null, opener;
  const dialog = get("service-dialog");
  const filter = get("service-guest");
  const format = value => money.format(value / 100);
  const guestName = id => data.guests.find(guest => guest.id === id)?.name ?? "";
  const place = id => data.plan.seats.indexOf(id) + 1;
  const ordersAt = id => {
    const wish = data.wishes?.find(entry => entry.guest_id === id);
    return personalEntries(id).map(row => ({...row,guestId:id,source:orderSource(row,wish)}));
  };
  const sourceLabel = row => row.source === "guest" ? "По просьбе гостя" :
    row.source === "menu_variant" ? "Из выбранного варианта меню" : "";
  const dishWithSource = row => row.name + (sourceLabel(row) ? " · " + sourceLabel(row) : "");
  const allShared = number => data.table_menu.rows.filter(row => row.table === number);
  const personalAt = (number, stage) => {
    if (data.admin || guestId != null) {
      const ids = guestId == null ? seatsFor(data.plan,number) : [guestId];
      return ids.flatMap(ordersAt).filter(row => stageOf(row) === stage);
    }
    return (data.table_menu.serving ?? []).filter(row => row.table === number && stageOf(row) === stage);
  };
  const knownTotal = rows => rows.reduce((sum,row) => sum + (cents(row) ?? 0),0);
  const qty = row => row.quantity == null ? "Количество уточняется" :
    row.quantity + " " + (row.unit === "бутылка" ? "бут." : row.unit && row.unit !== "порция" ? row.unit : "порц.");

  function option(label, pressed, handler) {
    const control = element("button",label);
    control.type = "button";
    control.setAttribute("aria-pressed", String(pressed));
    control.addEventListener("click",handler);
    return control;
  }

  function itemsAt(stage) {
    const grouped = new Map();
    for (const item of personalAt(table,stage)) {
      const group = grouped.get(item.name) ?? {name:item.name,quantity:0,items:[]};
      group.quantity += item.quantity;
      group.items.push(item);
      grouped.set(item.name,group);
    }
    if (!data.admin && guestId == null) {
      for (const item of ordersAt(data.member).filter(row => stageOf(row) === stage)) {
        grouped.get(item.name)?.items.push(item);
      }
    }
    return [...allShared(table).filter(row => stageOf(row) === stage), ...grouped.values()];
  }

  function imageFor(name) {
    const aliases = { "Лепешка тандырная":"Тандырная лепёшка", "Ассорти кавказских сыров":"Кавказские сыры" };
    return photoFor(name) || (aliases[name] ? photoFor(aliases[name]) : null);
  }

  function destination(row) {
    if (row.kind === "food") return "На общий стол";
    if (row.kind === "alcohol") return row.quantity == null ? "Бар · согласовать" : "На общий стол · алкоголь";
    const places = row.items.map(item => item.guestId).filter(id => id != null).map(place).sort((a,b) => a-b);
    if (!data.admin && guestId == null) return "Личные порции";
    return places.length ? "К местам " + places.join(", ") : "Личные порции";
  }

  function photo(name, large = false) {
    const media = element("div",null,"service-dish-photo");
    const source = imageFor(name);
    if (source) {
      const img = element("img");
      img.src = source;
      img.alt = "";
      img.loading = large ? "eager" : "lazy";
      img.decoding = "async";
      img.addEventListener("error",() => media.replaceChildren(element("span","Фото уточняется")), {once:true});
      media.append(img);
    } else media.append(element("span","Фото уточняется"));
    return media;
  }

  function openDish(row, control) {
    opener = control;
    const [,time,label] = stages.find(([key]) => key === activeStage);
    const heading = element("h3",row.name);
    heading.id = "service-dialog-title";
    const content = get("service-dialog-content");
    content.replaceChildren(photo(row.name,true),heading,
      element("p","Стол " + table + " · " + time + " · " + label),
      element("p",destination(row) + " · " + qty(row)));
    if (row.items?.some(item => item.guestId != null)) {
      const people = element("ul");
      for (const item of row.items.filter(item => item.guestId != null)) {
        const total = cents(item);
        people.append(element("li","Место " + place(item.guestId) + " · " + guestName(item.guestId) + " · " + qty(item) +
          (total == null ? "" : " · " + format(total)) + (sourceLabel(item) ? " · " + sourceLabel(item) : "")));
      }
      content.append(people);
    } else if (cents(row) != null) content.append(element("p","На весь стол · " + format(cents(row))));
    dialog.showModal();
  }
  dialog.addEventListener("close",() => opener?.focus());
  get("service-dialog-close").addEventListener("click",() => dialog.close());

  function redraw(focus) {
    const stageButtons = get("service-stages");
    const tableButtons = get("service-tables");
    tableButtons.replaceChildren(...(data.admin ? [1,2] : [table]).map(number =>
      option("Стол " + number + " · " + seatsFor(data.plan,number).length + " гостей",table === number,() => {
        table = number; guestId = null; redraw(["service-tables",data.admin ? number-1 : 0]);
      })));
    stageButtons.replaceChildren(...stages.map(([key,time,label],i) => {
      const control = option(null,key === activeStage,() => {
        activeStage = key; redraw(["service-stages",i]);
      });
      control.append(element("small",time),element("strong",label));
      return control;
    }));
    const seated = seatsFor(data.plan,table);
    const viewGuests = data.admin ? seated : [data.member];
    filter.replaceChildren(new Option("Весь стол",""),...viewGuests.map(id =>
      new Option("Место " + place(id) + " · " + guestName(id),id)));
    filter.value = guestId ?? "";
    if (focus) get(focus[0]).children[focus[1]]?.focus({preventScroll:true});

    const [,time,label] = stages.find(([key]) => key === activeStage);
    const rows = itemsAt(activeStage);
    const target = get("table-menu-content");
    const title = element("div",null,"service-stage-heading");
    title.append(element("p",time),element("h3",label));
    if (guestId != null) {
      const myRows = ordersAt(guestId);
      const split = allShared(table).reduce((sum,row) => sum +
        (data.admin ? sharedSplit(row,seated).get(guestId) ?? 0 : row.my_share_cents ?? 0),0);
      const total = knownTotal(myRows) + split;
      title.append(element("p",guestName(guestId) + " · место " + place(guestId) +
        (total ? " · по известным позициям " + format(total) : "")));
      const note = data.table_menu.notes?.guests?.[guestId];
      if (note) title.append(element("p",note,"muted"));
    } else if (data.admin) {
      title.append(element("p","Смета стола по известным позициям · " + format(knownTotal(seated.flatMap(ordersAt)) + knownTotal(allShared(table)))));
    }
    const grid = element("div",null,"service-dish-grid");
    for (const row of rows) {
      const card = element("button",null,"service-dish");
      card.type = "button";
      card.addEventListener("click",() => openDish(row,card));
      const body = element("span",null,"service-dish-caption");
      body.append(element("small",destination(row)),element("strong",row.name),element("span",qty(row)));
      const requests = row.items?.filter(item => item.source === "guest") ?? [];
      if (requests.length) {
        const names = [...new Set(requests.map(item => guestName(item.guestId)))];
        body.append(element("small", "По просьбе: " + names.join(", "), "service-choice-origin"));
      }
      if (row.items?.some(item => item.source === "menu_variant")) {
        const names = [...new Set(row.items.filter(item => item.source === "menu_variant").map(item => guestName(item.guestId)))];
        body.append(element("small", "Из выбранного меню: " + names.join(", "), "service-choice-origin"));
      }
      card.append(photo(row.name),body);
      grid.append(card);
    }
    target.replaceChildren(title,rows.length ? grid : element("p","На этот этап позиции пока не внесены.","service-empty"));
  }

  function restaurantTable(headers, rows) {
    const result = element("table",null,"restaurant-table");
    const head = element("thead");
    const header = element("tr");
    for (const name of headers) {
      const cell = element("th",name);
      cell.scope = "col";
      header.append(cell);
    }
    head.append(header);
    const body = element("tbody");
    for (const values of rows) {
      const row = element("tr");
      for (const value of values) row.append(element("td",value));
      body.append(row);
    }
    result.append(head,body);
    return result;
  }

  function renderRestaurant() {
    const target = get("restaurant-content");
    target.replaceChildren();
    if (!data?.admin) return;
    for (const number of [1,2]) {
      const seated = seatsFor(data.plan,number);
      const board = element("article",null,"restaurant-board");
      board.append(element("h3","Стол " + number + " · " + seated.length + " гостей"));
      const memo = data.table_menu.notes?.tables?.[number];
      if (memo) board.append(element("p",memo,"restaurant-memo"));
      for (const [key,time,label] of stages) {
        const rows = [];
          for (const row of allShared(number).filter(item => stageOf(item) === key)) {
            const pending = row.quantity == null;
            rows.push([pending ? "Бар · согласовать" : row.kind === "alcohol" ? "На стол · бар" :
              row.category === "drink" ? (key === "tea" ? "На стол · подать тёплым" : "На стол · вода и напитки") : "В центр стола",
              row.name,qty(row)]);
          }
        for (const id of seated) {
          for (const row of ordersAt(id).filter(item => stageOf(item) === key)) {
            rows.push(["Место " + place(id) + " · " + guestName(id),dishWithSource(row),qty(row)]);
          }
        }
        if (!rows.length) continue;
        const phase = element("section",null,"restaurant-phase");
        phase.append(element("h4",time + " · " + label),restaurantTable(["Куда","Что подать","Количество"],rows));
        board.append(phase);
      }
      const matrix = seated.map(id => {
        const person = data.guests.find(guest => guest.id === id);
        const orders = ordersAt(id);
        const limits = person?.profile?.[6] ?? "";
        const kitchenNote = /^нет заявленных|^ест всё|^не получено|^индивидуальный выбор не уточнён|^по анкете ограничений нет/i.test(limits) ? "" : limits;
        const servingNote = data.table_menu.notes?.guests?.[id]?.match(/^«Бахча»[^.]*\./i)?.[0] ?? "";
        const orderStatus = orders.length && orders.every(row => row.confirmed === true) ? "Подтверждено" :
          orders.length ? "Ждёт подтверждения" : "Нет заказа";
        return ["Место " + place(id) + " · " + guestName(id) + " · " + orderStatus,
          orders.length ? orders.map(row => row.name + " × " + row.quantity + (sourceLabel(row) ? " (" + sourceLabel(row).toLowerCase() + ")" : "")).join(", ") : "Личные блюда уточнить",
          [kitchenNote,servingNote].filter(Boolean).join(" ") || "—"];
      });
      board.append(element("h4","По гостям и особым отметкам"),
        restaurantTable(["Гость","Личные позиции","Примечание кухне"],matrix));
      target.append(board);
    }
  }

  filter.addEventListener("change",() => {
    guestId = filter.value === "" ? null : Number(filter.value);
    redraw();
  });
  get("restaurant-print").addEventListener("click",() => {
    document.body.classList.add("printing-restaurant");
    try { window.print(); } finally { document.body.classList.remove("printing-restaurant"); }
  });
  return { render(snapshot, view = "all") {
    const first = !data || data.member !== snapshot?.member;
    data = snapshot?.table_menu ? snapshot : null;
    if (!data) {
      if (dialog.open) dialog.close();
      opener = null;
      get("service-dialog-content").replaceChildren();
      filter.replaceChildren();
      get("table-menu-content").replaceChildren();
      get("restaurant-content").replaceChildren();
      return;
    }
    if (first || !data.admin) table = seatsFor(data.plan,1).includes(data.member) ? 1 : 2;
    if (first) { activeStage = "welcome"; guestId = null; }
    if (guestId != null && !seatsFor(data.plan,table).includes(guestId)) guestId = null;
    if (view === "menu" || view === "all") redraw();
    if (view === "restaurant" || view === "all") renderRestaurant();
  }};
}
