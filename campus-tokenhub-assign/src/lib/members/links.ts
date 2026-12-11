/**
 * 成员引导里用到的腾讯云地址。
 *
 * 集中在这里的唯一原因是：控制台改版或购买页换路径时只改这一处，
 * 指引页与「开通后三步」卡共用同一组常量，不会出现两处说法不一致。
 *
 * 注意：这里的地址面向「学校自己的腾讯云账号」，与门户自身的登录无关；
 * 门户登录用的是学校账号，腾讯云登录用的是申请时绑定的邮箱。
 */

/** 腾讯云控制台登录入口（成员账号用绑定邮箱登录）。 */
export const TENCENT_CLOUD_CONSOLE_URL = 'https://console.cloud.tencent.com/';

/** TokenHub 概览页：购买/开通资源、查看用量与创建 API Key 的入口。 */
export const TOKENHUB_OVERVIEW_URL = 'https://console.cloud.tencent.com/tokenhub/overview';
