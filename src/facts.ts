/** Evidence time belongs to the source, never to a cache hit or consolidation run. */
export function sourceTime(value: string): number | undefined {
  if (!/^\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:[ T].*)?$/.test(value)) return;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : undefined;
}

export function asksHistory(query: string): boolean {
  return /曾经|以前|之前|原来|过去|当时|那时|昔日|历史|先后|变迁|上次|去年|搬家前/.test(query);
}

function clean(text: string): string {
  return text.toLowerCase().replace(/\s+/g, '').replace(/[。.!！]+$/, '');
}

// Limit automatic resolution to simple statements with an unambiguous subject.
// Lists, past events and hypothetical plans must not retire a present fact.
export function factSlot(text: string): { key: string; value: string } | undefined {
  const s = clean(text);
  if (s.length > 100 || asksHistory(s) || /[?？,，。；;、]|曾住|可能|如果|打算|计划|准备|想要|或者|暂时/.test(s)) return;
  const match = /^(?:用户|我)(?:现在|目前|如今|已经|最近)?(?:居住在|住在|住址是|搬到|搬去了?|现居)(.{1,28})$/.exec(s);
  if (match) return { key: 'home', value: match[1]!.replace(/了$/, '') };
  const attribute = /^(?:用户|我)的?(生日|出生日期|手机号|手机号码|电话号码|手机|电脑|昵称|名字)(?:现在|目前|已经)?(?:是|叫|为|换成了?|改成了?)(.{1,40})$/.exec(s);
  if (attribute) return { key: attribute[1]!.replace('手机号码', '手机号'), value: attribute[2]! };
  const polarity = /^(?:用户|我)(?:现在|目前|已经)?(不再|不|没|从不)?(喜欢|爱吃|吃|喝|会|能吃|想吃|讨厌)(.{1,25}?)了?$/.exec(s);
  if (polarity) return { key: polarity[2]! + ':' + polarity[3]!, value: polarity[1] ? '-' : '+' };
  return;
}

export function sameStatement(a: string, b: string): boolean {
  if (clean(a) === clean(b)) return true;
  const x = factSlot(a), y = factSlot(b);
  return !!x && x.key === y?.key && x.value === y.value;
}

/** Explicitly protect different people, time frames and facts that can coexist. */
export function factRelation(a: string, b: string): 'distinct' | 'conflict' | undefined {
  const x = clean(a), y = clean(b);
  if (x === y) return;
  if (asksHistory(x) !== asksHistory(y)) return 'distinct';
  const person = (s: string) => /^(?:用户|我)的?(妈妈|爸爸|父亲|母亲|哥哥|弟弟|姐姐|妹妹|同事|室友|朋友|女朋友|男朋友|妻子|丈夫|儿子|女儿)/.exec(s)?.[1];
  if (person(x) !== person(y)) return 'distinct';
  const left = factSlot(x), right = factSlot(y);
  if (left && right && left.key === right.key && left.value !== right.value) return 'conflict';
  // Two pets may coexist. A correction about the same named pet remains eligible.
  if (/养(?:了|着|有)?(?:一只|一条|两只|两条)/.test(x) && /养(?:了|着|有)?(?:一只|一条|两只|两条)/.test(y)) {
    const species = (s: string) => /猫|狗|犬|鱼|鸟|兔|鼠/.exec(s)?.[0].replace('犬','狗');
    if (species(x) !== species(y)) return 'distinct';
    const name = (s: string) => /叫(.{1,10}?)的/.exec(s)?.[1];
    if (name(x) && name(y) && name(x) !== name(y)) return 'distinct';
  }
  const allergy = (s: string) => /对([^，,。]{1,18})过敏/.exec(s)?.[1];
  if (allergy(x) && allergy(y) && allergy(x) !== allergy(y)) return 'distinct';
  if (/喜欢|讨厌|爱好|擅长|爱吃|过敏|不吃|不喝|想去/.test(x + y) &&
      !x.includes(y) && !y.includes(x)) return 'distinct';
  if (left && right && left.key !== right.key && !left.key.includes(':') && !right.key.includes(':')) return 'distinct';
  return;
}

/** Unknown or tied dates are not a license to choose a winner. */
export function preferCurrent<T extends {content: string}>(items: T[], time: (item: T) => number | undefined): T[] {
  const dated = items.map(item => ({ item, slot: factSlot(item.content), at: time(item) }));
  const newest = new Map<string, number>();
  for (const {slot, at} of dated) {
    if (slot && at !== undefined && at > (newest.get(slot.key) ?? -Infinity)) newest.set(slot.key, at);
  }
  return dated.filter(({slot, at}) => !slot || at === undefined || at === newest.get(slot.key)).map(d => d.item);
}
