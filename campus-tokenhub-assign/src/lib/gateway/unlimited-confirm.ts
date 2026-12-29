/**
 * 「把默认并发应用到当前为不限的用户」的二次确认文案。
 *
 * 纯函数、无依赖：设置页（客户端组件）与服务端共用同一份口径，
 * 不让客户端为了拼一句话去引带网关客户端的服务端模块。
 *
 * MUST 写明「将从不限变为 N」：这是把并发从不限收紧到 N 的动作，
 * 管理员必须在点下去之前看到具体数字。
 */
export function unlimitedApplyConfirmText(input: {
  unlimited: number;
  imageConcurrency: number | null;
  audioConcurrency: number | null;
}): string {
  const parts: string[] = [];
  if (input.imageConcurrency != null) {
    parts.push(`图片并发将从不限变为 ${input.imageConcurrency}`);
  }
  if (input.audioConcurrency != null) {
    parts.push(`语音并发将从不限变为 ${input.audioConcurrency}`);
  }
  const effect = parts.length > 0 ? parts.join('、') : '不会改变任何并发';
  return `确认把默认并发应用到这 ${input.unlimited} 个当前为不限的用户？${effect}，生效后这些用户的图片 / 语音请求会开始受限。`;
}
