package com.blueberry.phone

import android.Manifest
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.provider.Settings
import android.text.InputType
import android.view.View
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.blueberry.phone.databinding.ActivityMainBinding
import java.io.File

/**
 * 宿主 Activity：用 WebView 承载小蓝莓 Web 应用（同一套聊天/酒馆/工具界面），
 * 并提供「启动手机代理」入口。真正的手机操作由 PhoneAgentService（无障碍）在后台执行。
 *
 * 2026-11-24：支持在 App 内改后端地址 / 令牌（长按「启动手机代理」打开），
 * 真机不再被写死的模拟器地址卡住。
 */
class MainActivity : AppCompatActivity() {

    private lateinit var binding: ActivityMainBinding
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var cameraUri: Uri? = null

    companion object {
        private const val REQ_FILE_CHOOSER = 2001
    }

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
        maybeAutoStartAgent()
    }

    override fun onResume() {
        super.onResume()
        refreshHint()
        maybeAutoStartAgent()
    }

    /** 无障碍已开启就自动拉起代理：不需要顶部按钮，也没有右上角齿轮 */
    private fun maybeAutoStartAgent() {
        if (!isAccessibilityEnabled() || PhoneAgentService.isRunning) return
        ContextCompat.startForegroundService(this, Intent(this, PhoneAgentService::class.java))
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
        // 没有这个，网页里的 <input type=file> 在 WebView 里点了没反应（相册/相机都打不开）
        wv.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView?,
                callback: ValueCallback<Array<Uri>>?,
                params: FileChooserParams?,
            ): Boolean {
                filePathCallback?.onReceiveValue(null)
                filePathCallback = callback
                cameraUri = null
                return try {
                    val intent = if (params?.isCaptureEnabled == true) {
                        createCameraIntent()
                    } else {
                        params?.createIntent() ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                            type = "*/*"
                            addCategory(Intent.CATEGORY_OPENABLE)
                        }
                    }
                    startActivityForResult(intent, REQ_FILE_CHOOSER)
                    true
                } catch (e: Exception) {
                    filePathCallback = null
                    Toast.makeText(this@MainActivity, "打不开文件选择器：${e.message}", Toast.LENGTH_SHORT).show()
                    false
                }
            }
        }
    }

    /** 网页里的 capture 输入 → 调系统相机，照片先写到 cache，再用 FileProvider 授权 */
    private fun createCameraIntent(): Intent {
        val photo = File(cacheDir, "camera_${System.currentTimeMillis()}.jpg")
        val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", photo)
        cameraUri = uri
        return Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
            putExtra(MediaStore.EXTRA_OUTPUT, uri)
            addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != REQ_FILE_CHOOSER) {
            super.onActivityResult(requestCode, resultCode, data)
            return
        }
        val cb = filePathCallback
        filePathCallback = null
        val cam = cameraUri
        cameraUri = null
        if (cb == null) return
        val result: Array<Uri>? = when {
            cam != null && resultCode == RESULT_OK -> arrayOf(cam)
            else -> WebChromeClient.FileChooserParams.parseResult(resultCode, data)
        }
        cb.onReceiveValue(result)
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
        Config.hintDone = true
        binding.panel.visibility = View.GONE
        Toast.makeText(this, "手机代理已启动，顶部提示不会再出现了", Toast.LENGTH_SHORT).show()
    }

    private fun refreshHint() {
        // 顶部提示默认永远不出现；需要时点右上角 ⚙ 手动打开
        binding.panel.visibility = View.GONE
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
