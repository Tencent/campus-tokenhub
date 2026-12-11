import { TENCENT_CLOUD_CONSOLE_URL, TOKENHUB_OVERVIEW_URL } from '@/lib/members/links';
import type { MemberApplication } from '@/lib/members/types';

/**
 * 已开通成员的「下一步」三步卡。
 *
 * 与状态卡分工：状态卡说明申请单当前是什么状态（结论），这里说明开通之后要做什么（动作）。
 * 纯静态展示，不加 `'use client'`——内容不随交互变化，没必要进客户端包。
 *
 * 文案刻意不写「点击左侧菜单」这类随控制台版本变化的路径，只给动作与外链。
 */

type Props = {
  application: MemberApplication;
};

function StepNumber({ value }: { value: number }) {
  return (
    <span
      aria-hidden
      className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-orange-soft text-[12px] font-semibold text-[#2657D6]"
    >
      {value}
    </span>
  );
}

function ExternalLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-brand-link underline decoration-brand-link/40 underline-offset-2 hover:decoration-brand-link"
    >
      {children}
      <span className="sr-only">（在新标签页打开）</span>
    </a>
  );
}

export function MemberNextSteps({ application }: Props) {
  return (
    <section className="rounded-card border border-line bg-white p-5">
      <h2 className="text-base font-semibold leading-6 text-ink-900">开通后三步</h2>
      <p className="mt-2 text-sm leading-6 text-ink-700">
        账号已开通，按下面三步完成后即可使用自己的 TokenHub 额度。
      </p>

      <ol className="mt-4 space-y-4">
        <li className="flex gap-3">
          <StepNumber value={1} />
          <div className="min-w-0">
            <p className="text-sm font-medium text-ink-900">激活账号</p>
            <p className="mt-1 text-sm leading-6 text-ink-700">
              腾讯云已向 <span className="text-ink-900">{application.email}</span>{' '}
              发送激活邮件。打开邮件里的链接设置登录密码即可完成激活；没收到时先查垃圾邮件，
              仍没有就联系管理员核对邮箱。
            </p>
          </div>
        </li>

        <li className="flex gap-3">
          <StepNumber value={2} />
          <div className="min-w-0">
            <p className="text-sm font-medium text-ink-900">登录腾讯云</p>
            <p className="mt-1 text-sm leading-6 text-ink-700">
              打开 <ExternalLink href={TENCENT_CLOUD_CONSOLE_URL}>腾讯云控制台</ExternalLink>
              ，用申请时绑定的邮箱登录。门户登录与腾讯云登录是两套账号，这里是腾讯云那一套。
            </p>
            <p className="mt-1 text-xs leading-5 text-ink-500">
              成员名：{application.memberName}
              {application.uin ? `　Uin：${application.uin}` : ''}
            </p>
          </div>
        </li>

        <li className="flex gap-3">
          <StepNumber value={3} />
          <div className="min-w-0">
            <p className="text-sm font-medium text-ink-900">购买 TokenHub</p>
            <p className="mt-1 text-sm leading-6 text-ink-700">
              进入 <ExternalLink href={TOKENHUB_OVERVIEW_URL}>TokenHub 概览页</ExternalLink>
              ，按需购买资源并创建 API Key。拿到的 Key 可填进支持 OpenAI 协议的客户端。
            </p>
          </div>
        </li>
      </ol>
    </section>
  );
}
