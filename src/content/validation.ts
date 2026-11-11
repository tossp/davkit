/** 诊断只携带安全定位，不包含属性值、UID、原文或底层异常。 */
export interface ContentValidationIssue {
  readonly code: string;
  readonly category: 'invalid' | 'unsupported';
  readonly message: string;
  /** 相对于资源根组件的子组件序号；根本身为 []。 */
  readonly componentPath: readonly number[];
  readonly property?: string;
}

/** valid 为真表示完成所支持范围的检查，且没有错误或无法确认的内容。 */
export interface ContentValidationResult {
  readonly valid: boolean;
  readonly issues: readonly ContentValidationIssue[];
}
