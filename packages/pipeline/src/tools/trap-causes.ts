/**
 * Curated Chinese labels for standard RISC-V `mcause` / `scause` trap causes.
 * Used to enrich UDB `exception_code/*.yaml` and `interrupt_code/*.yaml` without LLM calls.
 */
const EXCEPTION_ZH_BY_CODE: Record<number, string> = {
  0: "指令地址未对齐",
  1: "指令访问故障",
  2: "非法指令",
  3: "断点",
  4: "加载地址未对齐",
  5: "加载访问故障",
  6: "存储/AMO 地址未对齐",
  7: "存储/AMO 访问故障",
  8: "U 模式环境调用",
  9: "S 模式环境调用",
  10: "VS 模式环境调用",
  11: "M 模式环境调用",
  12: "指令缺页异常",
  13: "加载缺页异常",
  15: "存储/AMO 缺页异常",
  16: "双重异常（Double Trap）",
  18: "软件检查异常",
  19: "硬件错误",
  20: "指令客户机缺页异常",
  21: "加载客户机缺页异常",
  22: "虚拟指令异常",
  23: "存储/AMO 客户机缺页异常",
};

const INTERRUPT_ZH_BY_CODE: Record<number, string> = {
  0: "U 模式软件中断",
  1: "S 模式软件中断",
  2: "VS 模式软件中断",
  3: "M 模式软件中断",
  4: "U 模式定时器中断",
  5: "S 模式定时器中断",
  6: "VS 模式定时器中断",
  7: "M 模式定时器中断",
  8: "U 模式外部中断",
  9: "S 模式外部中断",
  10: "VS 模式外部中断",
  11: "M 模式外部中断",
  12: "S 模式客户机外部中断",
  13: "性能计数器溢出中断",
};

const TRAP_ZH_BY_NAME: Record<string, string> = {
  instruction_address_misaligned: "指令地址未对齐",
  instruction_access_fault: "指令访问故障",
  illegal_instruction: "非法指令",
  breakpoint: "断点",
  load_address_misaligned: "加载地址未对齐",
  load_access_fault: "加载访问故障",
  store_amo_address_misaligned: "存储/AMO 地址未对齐",
  store_amo_access_fault: "存储/AMO 访问故障",
  ecall_from_u: "U 模式环境调用",
  ecall_from_s: "S 模式环境调用",
  ecall_from_vs: "VS 模式环境调用",
  ecall_from_m: "M 模式环境调用",
  instruction_page_fault: "指令缺页异常",
  load_page_fault: "加载缺页异常",
  store_amo_page_fault: "存储/AMO 缺页异常",
  double_trap: "双重异常（Double Trap）",
  software_check: "软件检查异常",
  hardware_error: "硬件错误",
  instruction_guest_page_fault: "指令客户机缺页异常",
  load_guest_page_fault: "加载客户机缺页异常",
  virtual_instruction: "虚拟指令异常",
  store_amo_guest_page_fault: "存储/AMO 客户机缺页异常",
  supervisor_software_interrupt: "S 模式软件中断",
  virtual_supervisor_software_interrupt: "VS 模式软件中断",
  machine_software_interrupt: "M 模式软件中断",
  supervisor_timer_interrupt: "S 模式定时器中断",
  virtual_supervisor_timer_interrupt: "VS 模式定时器中断",
  machine_timer_interrupt: "M 模式定时器中断",
  supervisor_external_interrupt: "S 模式外部中断",
  virtual_supervisor_external_interrupt: "VS 模式外部中断",
  machine_external_interrupt: "M 模式外部中断",
  supervisor_guest_external_interrupt: "S 模式客户机外部中断",
  counter_overflow_interrupt: "性能计数器溢出中断",
};

export function resolveTrapCauseZh(
  name: string,
  interrupt: boolean,
  code: number,
  fallbackEn: string,
): string {
  const byName = TRAP_ZH_BY_NAME[name.toLowerCase()];
  if (byName) return byName;
  const byCode = interrupt ? INTERRUPT_ZH_BY_CODE[code] : EXCEPTION_ZH_BY_CODE[code];
  return byCode ?? fallbackEn;
}
