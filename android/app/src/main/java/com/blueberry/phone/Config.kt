package com.blueberry.phone

import android.content.Context
import android.content.SharedPreferences

/**
 * 后端地址 / 访问令牌配置（2026-11-24）。
 *
 * 旧版把 `10.0.2.2:3001`（安卓模拟器专用）写死在代码里 —— 真机上永远连不上。
 * 现在默认指向公网后端，并且可以在 App 里改（长按/点「服务器设置」），
 * 存在 SharedPreferences 里，重启仍在。
 *
 * 安全：后端如果设置了 `PHONE_CONTROL_TOKEN`，这里必须填同一个 token；
 * 否则公网上任何人都能给你的手机发指令。
 */
object Config {
    /**
     * 默认后端。Cloudflare Tunnel 的域名在国内实测只有 ~10KB/s，日常用不了，
     * 所以默认走 IP 直连；域名留在 App 的「服务器设置」里，等换香港/海外服务器再切。
     */
    const val DEFAULT_BASE_URL = "http://39.107.61.179"

    private const val PREFS = "blueberry_phone"
    private var prefs: SharedPreferences? = null

    fun init(ctx: Context) {
        prefs = ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    }

    /** 后端根地址，结尾不带 / */
    var baseUrl: String
        get() = (prefs?.getString("baseUrl", null) ?: DEFAULT_BASE_URL).trimEnd('/')
        set(value) {
            prefs?.edit()?.putString("baseUrl", value.trim().trimEnd('/'))?.apply()
        }

    /** 手机控制令牌（后端 PHONE_CONTROL_TOKEN，留空表示后端没设） */
    var token: String
        get() = prefs?.getString("token", null) ?: ""
        set(value) {
            prefs?.edit()?.putString("token", value.trim())?.apply()
        }

    /** 顶部「启动手机代理」提示是否已经完成使命：true 后不再自动出现 */
    var hintDone: Boolean
        get() = prefs?.getBoolean("hintDone", false) ?: false
        set(value) {
            prefs?.edit()?.putBoolean("hintDone", value)?.apply()
        }

    private fun q(token: String): String = if (token.isNotBlank()) "&token=$token" else ""

    // 原生端连接后端的 SSE 长连接（后端把指令作为 command 事件推下来）
    fun streamUrl(clientId: String): String =
        "$baseUrl/api/phone-control/stream?clientId=$clientId${q(token)}"

    // 原生端执行完把结果按 reqId 回报
    fun resultUrl(): String = "$baseUrl/api/phone-control/result"

    // 截图二进制（base64）回传后端的落盘地址，返回可访问 URL
    fun screenshotUrl(): String = "$baseUrl/api/phone-control/screenshot"
}
