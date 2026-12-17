import nodemailer, { Transporter } from 'nodemailer';
import { config } from '../config';
import { createLogger } from '../logger';

const log = createLogger('MailService');

class MailService {
  private transporter: Transporter | null = null;

  private getTransporter(): Transporter {
    if (!config.smtp.user || !config.smtp.pass) {
      throw new Error('SMTP 发信配置缺失，请检查 secrets.config.json');
    }

    if (!this.transporter) {
      this.transporter = nodemailer.createTransport({
        pool: true,
        maxConnections: 3,
        maxMessages: 100,
        host: config.smtp.host,
        port: config.smtp.port,
        secure: config.smtp.secure,
        auth: {
          user: config.smtp.user,
          pass: config.smtp.pass,
        },
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000,
      });
    }

    return this.transporter;
  }

  isConfigured(): boolean {
    return Boolean(config.smtp.host && config.smtp.user && config.smtp.pass);
  }

  async sendVerificationCode(
    toEmail: string,
    code: string,
    purpose: 'register' | 'reset' = 'register'
  ): Promise<void> {
    const transporter = this.getTransporter();
    const expireMin = config.auth.rateLimit.codeExpireMinutes;
    const actionLabel = purpose === 'reset' ? '重置登录密码' : '注册账号';
    const shortTag = purpose === 'reset' ? '重置密码验证码' : '注册验证码';

    const subject = `【${config.smtp.fromName}】${shortTag}：${code}`;
    const textBody = [
      `您好，`,
      ``,
      `您正在 ${config.smtp.fromName} 进行${actionLabel}，本次邮箱验证码为：${code}`,
      `验证码将在 ${expireMin} 分钟后失效，请勿向他人泄露。`,
      ``,
      `如非本人操作，请忽略此邮件。`,
    ].join('\n');

    const htmlBody = `
<!DOCTYPE html>
<html lang="zh-CN">
<body style="margin:0;padding:24px 16px;background-color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Helvetica Neue',Arial,sans-serif;color:#161617;">
  <div style="max-width:440px;margin:0 auto;border:1px solid rgba(22,22,23,0.10);border-radius:12px;padding:28px 24px;background-color:#ffffff;">
    <div style="font-size:15px;font-weight:600;color:#161617;margin-bottom:18px;">${config.smtp.fromName}</div>
    <p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#3a3a3c;">您正在进行${actionLabel}验证，请在页面输入以下 6 位验证码：</p>
    <div style="margin:20px 0;padding:14px 16px;border-radius:8px;background-color:#f5f7f6;text-align:center;font-size:26px;font-weight:700;letter-spacing:6px;color:#428675;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;">
      ${code}
    </div>
    <p style="margin:0 0 8px;font-size:12.5px;line-height:1.6;color:#8e8e93;">验证码有效期为 ${expireMin} 分钟，仅限单次验证使用。</p>
    <p style="margin:0;font-size:12px;line-height:1.6;color:#aeaeb2;">如非本人操作，请直接忽略本邮件。访问地址：https://cdz.termique.top</p>
  </div>
</body>
</html>`.trim();

    const t0 = Date.now();
    const info = await transporter.sendMail({
      from: `"${config.smtp.fromName}" <${config.smtp.user}>`,
      to: toEmail,
      subject,
      text: textBody,
      html: htmlBody,
    });

    // logger 内置 EMAIL_KEY_RE 自动对 to 字段脱敏
    log.info('验证码邮件发送成功', {
      purpose,
      to: toEmail,
      messageId: info.messageId,
      durationMs: Date.now() - t0,
    });
  }

  close(): void {
    if (this.transporter) {
      this.transporter.close();
      this.transporter = null;
    }
  }
}

export const mailService = new MailService();
