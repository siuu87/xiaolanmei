package com.blueberry.phone

import android.Manifest
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.InputType
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.blueberry.phone.databinding.ActivityMainBinding

/**
 * 宿主 Activity：用 WebView 承载小蓝莓 Web 应用（同一套聊天/酒馆/工具界面），
 * 并提供「启动手机代理」入口。真正的手机操作由 PhoneAgentService（无障碍）在后台执行。
 *
 * 2026-11-24：支持在 App 内改后端地址 / 令牌（长按「启动手机代理」打开），
 * 真机不再被写死的模拟器地址卡住。
 */
class MainActivity : AppCompatActivity() {

    private lateinit var binding: ActivityMainBinding

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        Config.init(this)
        askNotificationPermission()
        setupWebView(binding.webview)
        binding.webview.loadUrl(Config.baseUrl + "/")

        binding.btnStart.setOnClickListener { onStartAgent() }
        // 长按 = 服务器设置（地址 + 令牌）
        binding.btnStart.setOnLongClickListener {
            showServerDialog()
            true
        }
        refreshHint()
    }

    private fun setupWebView(wv: WebView) {
        wv.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            loadWithOverviewMode = true
            useWideViewPort = true
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
        }
        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: android.webkit.WebResourceRequest?): Boolean {
                return false // 站内链接都在 WebView 内打开
            }
        }
    }

    private fun askNotificationPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1001)
            }
        }
    }

    /** 服务器地址 / 令牌设置 */
    private fun showServerDialog() {
        val pad = (16 * resources.displayMetrics.density).toInt()
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad, pad, 0)
        }
        val urlInput = EditText(this).apply {
            hint = "后端地址，例如 http://39.107.61.179"
            setText(Config.baseUrl)
            inputType = InputType.TYPE_TEXT_VARIATION_URI
        }
        val tokenInput = EditText(this).apply {
            hint = "访问令牌（后端 PHONE_CONTROL_TOKEN，没设就留空）"
            setText(Config.token)
            inputType = InputType.TYPE_CLASS_TEXT
        }
        box.addView(urlInput)
        box.addView(tokenInput)

        AlertDialog.Builder(this)
            .setTitle("服务器设置")
            .setView(box)
            .setPositiveButton("保存") { _, _ ->
                Config.baseUrl = urlInput.text.toString().ifBlank { Config.DEFAULT_BASE_URL }
                Config.token = tokenInput.text.toString()
                binding.webview.loadUrl(Config.baseUrl + "/")
                refreshHint()
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun onStartAgent() {
        if (!isAccessibilityEnabled()) {
            binding.tvHint.text = "请先在「无障碍」里开启「木星手机代理」。如果开关灰着或显示「受设置限制」：设置 → 应用 → 木星 → 右上角 ⋮ → 允许受限设置，再回来开。"
            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            return
        }
        ContextCompat.startForegroundService(this, Intent(this, PhoneAgentService::class.java))
        binding.tvHint.text = "代理已启动（通知栏可见）。现在可以在木星里说「帮我打开微信」「截个图看看我在干嘛」了。\n长按此按钮可改服务器地址。"
    }

    private fun refreshHint() {
        binding.tvHint.text = if (isAccessibilityEnabled()) {
            "无障碍已开启 · 服务器 ${Config.baseUrl}\n点「启动手机代理」后即可用语音/文字指挥木星操作手机；长按此按钮改地址。"
        } else {
            "尚未开启无障碍。点「启动手机代理」会引导你去开启；长按可改服务器地址。"
        }
    }

    private fun isAccessibilityEnabled(): Boolean {
        val enabled = Settings.Secure.getString(contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES)
        return enabled?.contains("PhoneAccessibilityService", ignoreCase = true) == true
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (binding.webview.canGoBack()) binding.webview.goBack()
        else super.onBackPressed()
    }
}
