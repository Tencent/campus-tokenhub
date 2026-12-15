import { guardMemberPage } from '@/lib/portal/user-modes';
import { requireCurrentSession } from '@/lib/auth/current';
import Link from 'next/link';
import { TENCENT_CLOUD_CONSOLE_URL, TOKENHUB_OVERVIEW_URL } from '@/lib/members/links';

/**
 * 成员账号使用指引。
 *
 * 纯静态页：不读申请单、不调腾讯云，凭据没配好也能打开（导航入口在凭据缺失时隐藏，
 * 但直达链接仍应给出完整说明，而不是空白或降级提示）。
 *
 * 内容只写不随控制台版本变化的动作（查收邮件、用邮箱登录、打开 TokenHub 概览页），
 * 不写「点击左侧第几个菜单」这类换版就失效的路径描述。
 */

function SectionCard({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-card border border-line bg-white p-5">
      <h2 className="text-base font-semibold leading-6 text-ink-900">{title}</h2>
      <div className="mt-3 text-sm leading-6 text-ink-700">{children}</div>
    </section>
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

const NEED_REASONS = [
  '需要单独查看自己名下的消费账单并自行报销（发票抬头仍是学校主体）',
  '需要在腾讯云侧自行购买 TokenHub 资源，学校配额不够用',
  '课题或项目需要独立核算用量，不能和学校主账号混在一起',
];

const STEPS = [
  {
    title: '激活账号',
    body: (
      <>
        开通成功后腾讯云会向申请时填写的邮箱发送激活邮件。打开邮件里的链接，按提示设置登录密码即可完成激活。
        没收到时先查垃圾邮件；仍没有就联系学校管理员核对邮箱。
      </>
    ),
  },
  {
    title: '登录腾讯云',
    body: (
      <>
        打开 <ExternalLink href={TENCENT_CLOUD_CONSOLE_URL}>腾讯云控制台</ExternalLink>
        ，用申请时绑定的邮箱登录。这里的账号与门户登录是两套：门户用学校账号，腾讯云用这个邮箱。
      </>
    ),
  },
  {
    title: '购买 TokenHub',
    body: (
      <>
        进入{' '}
        <ExternalLink href={TOKENHUB_OVERVIEW_URL}>TokenHub 概览页</ExternalLink>
        ，按需购买资源、创建 API Key。拿到的 Key 可以直接填进各类支持 OpenAI 协议的客户端。
        费用记在这个成员账号名下的账单里，但开票主体是学校，抬头不会变成你个人。
      </>
    ),
  },
];

export default async function MembersGuidePage() {
  await guardMemberPage(await requireCurrentSession());
  return (
    <div className="flex flex-col gap-4">
      <header>
        <h1 className="text-xl font-semibold tracking-tight text-ink-900">成员账号使用指引</h1>
        <p className="mt-2 text-[13px] leading-[21px] text-ink-500">
          成员账号是学校腾讯云组织下的一个独立子账号：账单、资源与 API Key 都单独记在你名下，
          不和学校主账号混在一起。注意发票抬头仍是学校主体，不能开成个人或外单位抬头。
          要不要申请、开通后怎么用，这一页讲清楚。
        </p>
      </header>

      <SectionCard title="什么时候需要成员账号">
        <p>符合下面任意一条，就值得申请：</p>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          {NEED_REASONS.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
        <p className="mt-3 text-ink-500">
          如果只是日常用学校已开放的模型，额度由学校提供、费用不用你个人结算，
          那就<strong className="font-medium text-ink-700">不需要</strong>申请成员账号，
          直接回到「我的算力」创建 API Key 即可。
        </p>
      </SectionCard>

      <SectionCard title="怎么申请">
        <ol className="list-decimal space-y-1 pl-5">
          <li>在「成员账号」页填写姓名、联系邮箱、手机号与所属部门。</li>
          <li>提交后由学校管理员审核；资料填错可在待审核期间点「修改」后重新提交。</li>
          <li>审核通过即自动开通，无需你再操作腾讯云。</li>
          <li>开通成功后腾讯云会向你的邮箱发送激活邮件，接着看下一步。</li>
        </ol>
        <p className="mt-3 text-ink-500">
          开通未成功时（邮箱或手机号不可用、开通中断），页面会给出原因并允许修改后重新提交。
        </p>
      </SectionCard>

      <SectionCard title="开通后三步">
        <ol className="list-decimal space-y-3 pl-5">
          {STEPS.map((step) => (
            <li key={step.title}>
              <p className="font-medium text-ink-900">{step.title}</p>
              <p className="mt-1">{step.body}</p>
            </li>
          ))}
        </ol>
        <p className="mt-3 text-ink-500">
          开通成功后，「成员账号」页会把这同样的三步列在你的申请单下方，并显示成员名与 Uin 方便核对。
        </p>
      </SectionCard>

      <SectionCard title="注意事项">
        <ul className="list-disc space-y-1 pl-5">
          <li>
            成员账号由学校腾讯云组织创建，本人不能自行删除。需要关停时，先由本人清理该账号下的所有资源
            （API Key、已购资源等），再联系学校管理员在「成员审核」页删除；删除不可恢复，
            清理不干净会卡在注销审核。
          </li>
          <li>门户登录与腾讯云登录是两套账号：门户用学校账号，腾讯云用申请时绑定的邮箱。</li>
          <li>
            申请时填的邮箱必须<strong className="font-medium text-ink-700">从未注册过腾讯云</strong>
            ：开通时系统会用这个邮箱新建一个腾讯云账号（再以成员身份加入学校组织），
            所以一个邮箱只能开一个成员账号。已经注册过腾讯云的邮箱会开通失败，需要换一个没用过的邮箱；
            开通后再换邮箱由管理员处理。
          </li>
        </ul>
      </SectionCard>

      <p className="text-[13px] leading-[21px] text-ink-500">
        准备好了？回到{' '}
        <Link href="/members" className="text-brand-link underline underline-offset-2">
          成员账号
        </Link>{' '}
        页提交申请。
      </p>
    </div>
  );
}
