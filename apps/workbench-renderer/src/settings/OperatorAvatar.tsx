import type { RefObject } from "react";

import { AiAvatar } from "../icons";

/**
 * 操作者头像：上传过自定义图片时显示图片，否则回落到 Tarness 橙/黑品牌头像
 * （浅色主题橙色、深色主题黑色，由 `.ai-avatar` 的主题规则切换）。
 */
export function OperatorAvatar({
  src,
  className,
  avatarRef,
}: {
  readonly src: string;
  readonly className?: string;
  readonly avatarRef?: RefObject<HTMLElement | null>;
}) {
  if (src) {
    return (
      <img
        ref={(node) => {
          if (avatarRef) avatarRef.current = node;
        }}
        className={className}
        src={src}
        alt=""
        draggable={false}
      />
    );
  }
  return <AiAvatar className={className} nodeRef={avatarRef as RefObject<HTMLSpanElement | null> | undefined} />;
}