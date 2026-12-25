// History of records in memory: keeps the last 30 minutes by record time.

export class History {
  constructor(windowMs = 30 * 60 * 1000) {
    this.windowMs = windowMs;
    this.records = [];
  }

  push(record) {
    this.records.push(record);
    const oldest = record.t - this.windowMs;
    let drop = 0;
    while (drop < this.records.length && this.records[drop].t < oldest) drop++;
    if (drop > 0) this.records.splice(0, drop);
  }

  list() {
    return this.records;
  }

  get last() {
    return this.records[this.records.length - 1] ?? null;
  }
}
