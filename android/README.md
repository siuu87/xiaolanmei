# 小蓝莓手机代理（Android）

把手机变成小蓝莓的「眼睛和手」：读取当前屏幕、截图、点按、滑动、输入、打开 App。
网页端在聊天里说「看看我在干嘛 / 截个图发我」时，模型会调用这些能力。

## APK 在哪

已经构建好的调试包：

```
导出/apk/小蓝莓手机代理-debug.apk
```

> 这是 debug 签名包，能直接装；以后要长期用/上架再换 release 签名。

## 安装（小米 / HyperOS）

1. 把 APK 传到手机（数据线 / 微信文件传输助手 / 网盘都行），点开安装；
   系统会提示「未知来源应用」，允许安装即可。
2. 打开「小蓝莓手机代理」：
   - 允许通知（前台服务需要常驻通知）；
   - App 里就是小蓝莓网页版。
3. 开无障碍：系统设置 → 无障碍 → 已下载的应用 → **小蓝莓手机代理** → 开启。
4. 回到 App 点 **启动手机代理**。
   - 会弹通知「手机代理已启动」；
   - 长按这个按钮可以改 **服务器地址 / 访问令牌**。
5. 防杀：
   - 设置 → 应用设置 → 小蓝莓手机代理 → **省电策略：无限制**；
   - **自启动：允许**；
   - 最近任务里给它加锁，别一键清理掉。

## 默认连哪里

默认连 `https://app.callisto1013.homes`（Cloudflare Tunnel，HTTPS，**不需要备案**）。
`callisto1013.homes` 根域名目前被 Cloudflare 上一个旧 Worker 路由挡着（1003），
所以用 `app.` 子域；以后把那个 Worker 路由删掉，根域名也能用。
长按 App 里的「启动手机代理」可以随时改地址。

## 安全（重要）

如果后端 `.env` 里设置了 `PHONE_CONTROL_TOKEN`，这里必须填同一个 token；
否则**任何知道你服务器地址的人都能给手机发指令**。设置方法（服务器 root）：

```bash
grep -q PHONE_CONTROL_TOKEN /opt/xiaolanmei/后端/.env || \
  echo "PHONE_CONTROL_TOKEN=$(openssl rand -hex 16)" >> /opt/xiaolanmei/后端/.env
systemctl restart xiaolanmei
grep PHONE_CONTROL_TOKEN /opt/xiaolanmei/后端/.env
```

把打印出来的值填进 App 的「服务器设置」。

## 让 AI 真的会用

手机代理只负责「能执行」；要让白起主动截图/看屏幕，还需要：

1. 网页端「设置 → API 站子」配一个支持工具调用的模型；
2. 聊天里直接说：「看看我在干嘛」「截个图发我」「帮我打开微信」。

截图会以图片气泡回到聊天里；银行/支付等安全页面系统会返回黑屏，这是 Android 的限制。

## 自己重新构建

```bash
# JDK 17 + Android SDK 34 + Gradle 8.9
cd android
gradle assembleDebug
# 产物：app/build/outputs/apk/debug/app-debug.apk
```

注意：AGP 不支持中文路径，构建时把 `android/` 拷到纯英文路径（如 `D:\xlm-android`）再构建；
`local.properties` 里的 `sdk.dir` 指向你的 Android SDK。
