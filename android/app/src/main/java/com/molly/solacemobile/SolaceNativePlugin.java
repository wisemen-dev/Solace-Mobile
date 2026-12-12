package com.molly.solacemobile;

import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.UriPermission;
import android.content.pm.ResolveInfo;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.Bridge;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Solace 的少量原生能力（官方插件没有覆盖的部分）：
 * - 按包名拉起外部应用（Olib 下载器），按关键字检索可启动应用
 * - SAF 目录授权（ACTION_OPEN_DOCUMENT_TREE + 持久化读权限）
 * - 递归枚举授权目录下的 PDF（DocumentsContract 树查询）
 * - 原生流式复制 + SHA-256（内容不过 JS 桥的导入管线）
 *
 * 文件 IO 走单线程执行器：插件方法默认在主线程执行，枚举/读取大文件
 * 必须让出；回包统一经 Bridge.execute 派发到 Capacitor 桥线程，避免并发
 * 访问 Bridge.savedCalls。
 */
@CapacitorPlugin(name = "SolaceNative")
public class SolaceNativePlugin extends Plugin {

    private final ExecutorService io = Executors.newSingleThreadExecutor();
    // 互斥保护（R5-26）：Capacitor 单插件仅存一个 lastPluginCallId，并发双击
    // pickFolder/pickPdfs 会覆盖并泄漏前一个 PluginCall
    private final AtomicBoolean pickerInFlight = new AtomicBoolean(false);

    @Override
    protected void handleOnDestroy() {
        pickerInFlight.set(false);
        io.shutdownNow();
        super.handleOnDestroy();
    }

    private void resolveOnBridge(PluginCall call, JSObject res) {
        if (call == null) return;
        Bridge b = getBridge();
        if (b != null) b.execute(() -> call.resolve(res));
        else call.resolve(res);
    }

    private void rejectOnBridge(PluginCall call, String msg) {
        if (call == null) return;
        Bridge b = getBridge();
        if (b != null) b.execute(() -> call.reject(msg));
        else call.reject(msg);
    }

    private void runIo(PluginCall call, Runnable task) {
        try {
            io.execute(task);
        } catch (RejectedExecutionException e) {
            rejectOnBridge(call, "插件已销毁，无法执行任务");
        }
    }

    /* ---- 应用启动（对应桌面端 spawn 外部工具） ---- */

    @PluginMethod
    public void findApps(PluginCall call) {
        String keyword = call.getString("keyword", "");
        // 全量枚举 + 逐个 loadLabel 都是重活（Olib 检测还会按多关键字连查），
        // 必须让出主线程，否则设置面板「检测…」期间界面冻结
        runIo(call, () -> {
            try {
                String kw = keyword == null ? "" : keyword.toLowerCase(Locale.ROOT);
                Intent main = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
                List<ResolveInfo> apps = getContext().getPackageManager().queryIntentActivities(main, 0);
                JSArray out = new JSArray();
                for (ResolveInfo app : apps) {
                    String pkg = app.activityInfo.packageName;
                    String label = String.valueOf(app.loadLabel(getContext().getPackageManager()));
                    if (!kw.isEmpty()
                            && !pkg.toLowerCase(Locale.ROOT).contains(kw)
                            && !label.toLowerCase(Locale.ROOT).contains(kw)) continue;
                    JSObject o = new JSObject();
                    o.put("package", pkg);
                    o.put("label", label);
                    out.put(o);
                }
                JSObject res = new JSObject();
                res.put("apps", out);
                resolveOnBridge(call, res);
            } catch (Exception e) {
                JSObject res = new JSObject();
                try { res.put("apps", new JSArray()); res.put("error", String.valueOf(e)); } catch (Exception ignored) {}
                resolveOnBridge(call, res);
            }
        });
    }

    @PluginMethod
    public void launchApp(PluginCall call) {
        String pkg = call.getString("package", "");
        // 包解析同样是 PackageManager 查询，放到 io 线程与 findApps 保持一致
        runIo(call, () -> {
            JSObject res = new JSObject();
            try {
                Intent intent = pkg == null ? null : getContext().getPackageManager().getLaunchIntentForPackage(pkg);
                if (intent == null) {
                    res.put("ok", false);
                    resolveOnBridge(call, res);
                    return;
                }
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
                res.put("ok", true);
            } catch (Exception e) {
                res.put("ok", false);
                res.put("error", String.valueOf(e.getMessage()));
            }
            resolveOnBridge(call, res);
        });
    }

    /* ---- SAF 目录授权（对应桌面端的「选择监视文件夹」） ---- */

    @PluginMethod
    public void pickFolder(PluginCall call) {
        if (!pickerInFlight.compareAndSet(false, true)) {
            call.reject("已有文件选择器正在打开");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        try {
            startActivityForResult(call, intent, "pickFolderResult");
        } catch (ActivityNotFoundException | SecurityException e) {
            pickerInFlight.set(false);
            call.reject("系统未提供文件夹选择器：" + e.getMessage());
        }
    }

    @ActivityCallback
    private void pickFolderResult(PluginCall call, ActivityResult result) {
        pickerInFlight.set(false);
        if (call == null) return;
        if (result == null || result.getResultCode() != android.app.Activity.RESULT_OK || result.getData() == null) {
            JSObject canceled = new JSObject();
            canceled.put("canceled", true);
            call.resolve(canceled);
            return;
        }
        Uri uri = result.getData().getData();
        if (uri == null) {
            // 个别 ROM 会回 RESULT_OK 但不带 URI：按取消处理，否则 io 线程 NPE
            // 会让 JS 端 promise 永不落定（「浏览…」静默卡死）
            JSObject canceled = new JSObject();
            canceled.put("canceled", true);
            call.resolve(canceled);
            return;
        }
        // 持久化授权与目录名查询都是磁盘 IO，统一挪到 io 线程
        runIo(call, () -> {
            try {
                JSObject res = new JSObject();
                // take 是否成功决定后续策略（全量审查 P3）：失败时**不释放**旧授权
                // ——否则「新授权没拿到、旧授权又被放」，下次会话补扫必失败且用户
                // 无从恢复；此时旧授权保留、本次会话仍可用新 URI 读
                boolean persisted = false;
                try {
                    getContext().getContentResolver().takePersistableUriPermission(uri,
                            Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    persisted = true;
                } catch (Exception e) {
                    // 部分 ROM 不支持持久化（SecurityException）或其他运行时异常：
                    // 按「未持久化」处理，本次会话仍可读新 URI，下次需重选
                }
                // 系统持久化授权有上限（旧 Android 128 个）：反复换监视目录会积累
                // 旧授权，逼近上限后新授权静默失败——仅在本次持久化**成功**后
                // 释放其余（含上次失败残留的旧授权，腾出配额）
                if (persisted) {
                    try {
                        for (UriPermission p : getContext().getContentResolver().getPersistedUriPermissions()) {
                            if (p.getUri().equals(uri)) continue;
                            try {
                                getContext().getContentResolver().releasePersistableUriPermission(p.getUri(),
                                        Intent.FLAG_GRANT_READ_URI_PERMISSION);
                            } catch (Exception ignored) {
                            }
                        }
                    } catch (Exception ignored) {
                    }
                }
                res.put("canceled", false);
                res.put("persisted", persisted);
                res.put("uri", uri.toString());
                res.put("name", queryDisplayName(uri));
                resolveOnBridge(call, res);
            } catch (Exception e) {
                rejectOnBridge(call, "处理所选文件夹失败：" + e.getMessage());
            }
        });
    }

    private String queryDisplayName(Uri treeUri) {
        // 标准 SAF 需先将 tree URI 转为根 document URI 再查 DISPLAY_NAME（R5-30）
        Uri target = treeUri;
        try {
            String treeId = DocumentsContract.getTreeDocumentId(treeUri);
            if (treeId != null) {
                target = DocumentsContract.buildDocumentUriUsingTree(treeUri, treeId);
            }
        } catch (Exception ignored) {
        }
        try (Cursor c = getContext().getContentResolver().query(
                target,
                new String[]{DocumentsContract.Document.COLUMN_DISPLAY_NAME},
                null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int idx = c.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME);
                if (idx >= 0) {
                    String name = c.getString(idx);
                    if (name != null && !name.trim().isEmpty()) return name;
                }
            }
        } catch (Exception ignored) {
        }
        return "所选文件夹";
    }

    /* ---- 授权目录枚举与读取 ---- */

    @PluginMethod
    public void listPdfs(PluginCall call) {
        String uri = call.getString("uri", "");
        runIo(call, () -> resolveOnBridge(call, listPdfsImpl(uri)));
    }

    private JSObject listPdfsImpl(String uriStr) {
        JSObject res = new JSObject();
        JSArray files = new JSArray();
        try {
            Uri tree = Uri.parse(uriStr);
            walkTree(tree, DocumentsContract.getTreeDocumentId(tree), files, 0, new HashSet<>());
            res.put("files", files);
        } catch (Exception e) {
            res.put("error", "无法读取该文件夹：" + e.getMessage());
        }
        return res;
    }

    // 递归深度上限：下载目录通常是浅的，防环形引用/异常深目录拖死扫描。
    // 12 层覆盖「下载器/作者/系列」这类常见嵌套；配合 visitedDocIds 防符号环
    private static final int MAX_DEPTH = 12;

    private void walkTree(Uri tree, String docId, JSArray out, int depth, Set<String> visited) throws Exception {
        if (depth > MAX_DEPTH || docId == null || !visited.add(docId)) return;
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(tree, docId);
        try (Cursor c = getContext().getContentResolver().query(childrenUri, new String[]{
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE,
                DocumentsContract.Document.COLUMN_SIZE,
                DocumentsContract.Document.COLUMN_LAST_MODIFIED
        }, null, null, null)) {
            if (c == null) {
                // 根目录查询返回 null 时抛错而非静默回空列表（R5-06），
                // 避免 olib-watch 误以为文件夹已清空而擦除全部监视状态
                if (depth == 0) throw new IllegalStateException("系统未返回目录内容（权限可能已失效）");
                return;
            }
            // 按列名查索引（R5-06）：第三方 DocumentsProvider 可能忽略 projection 返回默认列序
            int idIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID);
            int nameIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME);
            int mimeIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE);
            int sizeIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE);
            int mtimeIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED);
            if (idIdx < 0) {
                if (depth == 0) throw new IllegalStateException("目录提供方缺少文档标识列");
                return;
            }
            while (c.moveToNext()) {
                String id = c.getString(idIdx);
                if (id == null) continue;
                String name = nameIdx >= 0 ? c.getString(nameIdx) : null;
                String mime = mimeIdx >= 0 ? c.getString(mimeIdx) : null;
                // Provider 不提供元数据时 getLong(null) 得 0，会让「两次枚举相同」
                // 被误判为稳定；用 -1 显式表示未知，交给 JS 跳过/提示
                long size = (sizeIdx >= 0 && !c.isNull(sizeIdx)) ? c.getLong(sizeIdx) : -1;
                long mtime = (mtimeIdx >= 0 && !c.isNull(mtimeIdx)) ? c.getLong(mtimeIdx) : -1;
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    try {
                        walkTree(tree, id, out, depth + 1, visited);
                    } catch (Exception ignored) {
                        // 单个子目录读取失败（Provider 抖动/权限受限）不中断整轮枚举
                    }
                } else if (name != null && name.toLowerCase(Locale.ROOT).endsWith(".pdf")) {
                    JSObject o = new JSObject();
                    o.put("name", name);
                    o.put("uri", DocumentsContract.buildDocumentUriUsingTree(tree, id).toString());
                    o.put("size", size);
                    o.put("mtime", mtime);
                    out.put(o);
                }
            }
        }
    }

    /* ---- 原生导入管线（性能关键路径） ----
       文件内容经 JS 桥以 base64 往返会让主线程卡死数秒（实测纯 JS 编码
       10MB≈1.1s，全部阻塞 UI）；以下方法让内容全程不过 JS：
       SAF 多选 → 原生流式（复制 + 哈希一次完成）进资料库 */

    @PluginMethod
    public void pickPdfs(PluginCall call) {
        if (!pickerInFlight.compareAndSet(false, true)) {
            call.reject("已有文件选择器正在打开");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        // 与 EXTRA_MIME_TYPES 配合使用 */*（R5-29）：只设 application/pdf 会导致部分 OEM
        // 选择器隐藏标成 application/octet-stream 的 PDF；导入侧保留 .pdf 扩展名校验
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/pdf", "application/octet-stream"});
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        try {
            startActivityForResult(call, intent, "pickPdfsResult");
        } catch (ActivityNotFoundException | SecurityException e) {
            pickerInFlight.set(false);
            call.reject("系统未提供文件选择器：" + e.getMessage());
        }
    }

    @ActivityCallback
    private void pickPdfsResult(PluginCall call, ActivityResult result) {
        pickerInFlight.set(false);
        if (call == null) return;
        if (result == null || result.getResultCode() != android.app.Activity.RESULT_OK || result.getData() == null) {
            JSObject canceled = new JSObject();
            canceled.put("canceled", true);
            call.resolve(canceled);
            return;
        }
        ClipData clip = result.getData().getClipData();
        Uri single = result.getData().getData();
        // 文档名/大小要走 ContentResolver 查询（磁盘 IO），挪到 io 线程，
        // 不占插件默认的主线程
        runIo(call, () -> {
            try {
                JSObject res = new JSObject();
                JSArray files = new JSArray();
                if (clip != null) {
                    for (int i = 0; i < clip.getItemCount(); i++) {
                        ClipData.Item item = clip.getItemAt(i);
                        Uri itemUri = item != null ? item.getUri() : null;
                        if (itemUri != null) files.put(docEntry(itemUri));
                    }
                } else if (single != null) {
                    files.put(docEntry(single));
                }
                res.put("canceled", false);
                res.put("files", files);
                resolveOnBridge(call, res);
            } catch (Exception e) {
                rejectOnBridge(call, "读取所选文件信息失败：" + e.getMessage());
            }
        });
    }

    // SAF 文档的展示名与大小（选择器返回的 uri 直接可查）
    private JSObject docEntry(Uri uri) {
        JSObject o = new JSObject();
        o.put("uri", uri.toString());
        String name = null;
        long size = -1;
        try (Cursor c = getContext().getContentResolver().query(uri, null, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int ni = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int si = c.getColumnIndex(OpenableColumns.SIZE);
                if (ni >= 0) name = c.getString(ni);
                if (si >= 0 && !c.isNull(si)) size = c.getLong(si);
            }
        } catch (Exception ignored) {
        }
        if (name == null || name.trim().isEmpty()) {
            // 缺 DISPLAY_NAME 时仅尝试从 URI 尾段提取真实文件名，不伪造 .pdf（R5-29），
            // 防止未知 octet-stream 非 PDF 绕过扩展名防线
            String seg = uri.getLastPathSegment();
            if (seg != null) {
                int slash = seg.lastIndexOf('/');
                if (slash >= 0) seg = seg.substring(slash + 1);
                int colon = seg.lastIndexOf(':');
                if (colon >= 0) seg = seg.substring(colon + 1);
                if (!seg.trim().isEmpty()) name = seg.trim();
            }
        }
        o.put("name", name != null ? name : "");
        o.put("size", size);
        return o;
    }

    // 资料库根（与 fs-adapter 的 Directory.External + SolaceLibrary 同一位置）。
    // relPath 来自 JS 桥，必须严格落在库目录内（禁止空路径指向根本身、禁止 ../ 逃逸）。
    private File libraryFile(String relPath) {
        File ext = getContext().getExternalFilesDir(null);
        if (ext == null) throw new IllegalStateException("应用外部存储目录不可用");
        if (relPath == null || relPath.trim().isEmpty()) {
            throw new IllegalStateException("路径不能为空");
        }
        File base = new File(ext, "SolaceLibrary");
        File f = new File(base, relPath);
        String baseCanonical, canonical;
        try {
            baseCanonical = base.getCanonicalPath();
            canonical = f.getCanonicalPath();
        } catch (java.io.IOException e) {
            throw new IllegalStateException("路径规范化失败: " + relPath, e);
        }
        if (!canonical.startsWith(baseCanonical + File.separator)) {
            throw new IllegalStateException("路径越出资料库: " + relPath);
        }
        return f;
    }

    // 复制的同时计算 SHA-256：一次读取完成两件事，且哈希与副本内容严格
    // 同源——彻底消除「先哈希后复制」之间文件仍在被写入的竞态
    @PluginMethod
    public void copyAndHash(PluginCall call) {
        String uri = call.getString("uri", "");
        String destPath = call.getString("destPath", "");
        runIo(call, () -> {
            JSObject res = new JSObject();
            File dest = null;
            boolean openedOut = false;
            try {
                Uri srcUri = Uri.parse(uri == null ? "" : uri);
                if (srcUri == null || !"content".equalsIgnoreCase(srcUri.getScheme())) {
                    throw new IllegalStateException("仅支持 content:// 来源");
                }
                dest = libraryFile(destPath);
                try (InputStream in = getContext().getContentResolver().openInputStream(srcUri)) {
                    if (in == null) throw new IllegalStateException("无法打开文件");
                    MessageDigest md = MessageDigest.getInstance("SHA-256");
                    File parent = dest.getParentFile();
                    if (parent != null) {
                        //noinspection ResultOfMethodCallIgnored
                        parent.mkdirs();
                    }
                    long total = 0;
                    try (FileOutputStream out = new FileOutputStream(dest)) {
                        openedOut = true;
                        byte[] buf = new byte[262144];
                        int n;
                        while ((n = in.read(buf)) != -1) {
                            if (n == 0) continue;
                            out.write(buf, 0, n);
                            md.update(buf, 0, n);
                            total += n;
                        }
                    }
                    res.put("size", total);
                    res.put("hash", toHex(md.digest()));
                }
            } catch (Exception e) {
                // 仅在已打开输出流后才清理半截文件（R5-28），避免写前故障误删已有文件
                if (openedOut && dest != null) {
                    //noinspection ResultOfMethodCallIgnored
                    dest.delete();
                }
                res.put("error", "复制失败：" + e.getMessage());
            }
            resolveOnBridge(call, res);
        });
    }

    // 库内文件的原生流式哈希：旧桌面库（0.9.x 之前）条目缺 hash，补算时
    // 不再走 base64 过桥的 JS 慢路径
    @PluginMethod
    public void hashLibraryPath(PluginCall call) {
        String path = call.getString("path", "");
        runIo(call, () -> {
            JSObject res = new JSObject();
            try {
                File src = libraryFile(path);
                try (InputStream in = new java.io.FileInputStream(src)) {
                    MessageDigest md = MessageDigest.getInstance("SHA-256");
                    byte[] buf = new byte[262144];
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        if (n > 0) md.update(buf, 0, n);
                    }
                    res.put("hash", toHex(md.digest()));
                }
            } catch (Exception e) {
                res.put("error", String.valueOf(e.getMessage()));
            }
            resolveOnBridge(call, res);
        });
    }

    private static String toHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) sb.append(String.format(Locale.ROOT, "%02x", b));
        return sb.toString();
    }
}
