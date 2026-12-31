export class Draft {
  value: string;
  revision: number;
  generation = 0;
  confirmed = 0;
  error = "";
  constructor(value: string, revision: number) {
    this.value = value;
    this.revision = revision;
  }
  get dirty() {
    return this.generation !== this.confirmed || !!this.error;
  }
  edit(value: string) {
    this.value = value;
    this.generation++;
  }
  capture() {
    return {
      value: this.value,
      generation: this.generation,
      revision: this.revision,
    };
  }
  ack(sent: { generation: number }, revision: number) {
    this.confirmed = Math.max(this.confirmed, sent.generation);
    this.revision = revision;
    this.error = "";
  }
  reject(error: string) {
    this.error = error;
  }
}
