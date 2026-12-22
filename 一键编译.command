#!/bin/zsh -f
# 双击编译 abf。只生成安装包，不退出或安装应用。
set -o pipefail

fail() {
  print -u2 -r -- "未完成：$1"
  if [[ -t 0 ]]; then
    read -r "?按回车键结束…"
  fi
  exit 1
}

launcher=${0:A}
project=${launcher:h}
if [[ ! -f "$project/package.json" ]]; then
  project="$HOME/Desktop/agent-abf"
fi
cd -P -- "$project" 2>/dev/null || fail "找不到 $project，请把本文件放进 abf 项目根目录后双击。"
[[ -f package.json && -f scripts/package.mjs ]] || fail "$PWD 里没有找到 abf 的打包脚本。"

# 只升级已知的旧版；项目里自行修改过的入口不动。
if [[ "${launcher:h}" != "$PWD" ]]; then
  entry="$PWD/一键编译.command"
  [[ ! -L "$entry" ]] || fail "$entry 是链接，未覆盖。"
  if [[ ! -e "$entry" ]]; then
    /bin/cp -n "$launcher" "$entry" || fail "无法复制到 $entry"
  elif [[ -f "$entry" ]] && ! /usr/bin/cmp -s "$launcher" "$entry"; then
    old=$(/usr/bin/shasum -a 256 < "$entry")
    [[ ${old%% *} == ad1ab52a20decd89f703c905b981e0f585cc50fd03d41f40e949961fc3451bfe ]] ||
      fail "$entry 已被修改，未覆盖。"
    update=$(/usr/bin/mktemp "$PWD/.abf-launcher.XXXXXX") || fail "无法创建升级文件。"
    /bin/cp "$launcher" "$update" && /bin/chmod 755 "$update" &&
      /bin/mv -f "$update" "$entry" || fail "无法更新 $entry"
  fi
  [[ -f "$entry" ]] && /usr/bin/cmp -s "$launcher" "$entry" ||
    fail "$entry 已存在且内容不同，未覆盖。"
  /bin/chmod u+x "$entry" || fail "无法设置启动权限。"
  print -r -- "下次可直接双击：$entry"
fi

# 从 Finder 启动时，终端可能没有加载 nvm 或 Homebrew。
path=("${NVM_DIR:-$HOME/.nvm}"/versions/node/v24.*/bin(N/nOn)
      /opt/homebrew/opt/node@24/bin /usr/local/opt/node@24/bin
      "${path[@]}" /opt/homebrew/bin /usr/local/bin)
command -v npm >/dev/null && node -e 'process.exit(Number(process.versions.node.split(".")[0]) < 24 ? 1 : 0)' 2>/dev/null ||
  fail "请安装 Node.js 24（含 npm）后重试。"

if [[ ! -x node_modules/.bin/tsc || ! -x node_modules/.bin/vite ||
      ! -f node_modules/@electron/packager/package.json || ! -f node_modules/electron/package.json ||
      package-lock.json -nt node_modules/.package-lock.json ]]; then
  print "正在按项目锁文件准备依赖，首次运行可能需要联网…"
  npm ci --include=dev --no-audit --no-fund || fail "依赖安装失败，请查看上方的 npm 错误。"
fi

# Electron 会把整个项目复制到输出目录下的临时目录，输出不能位于项目内。
base=${TMPDIR:-/private/tmp}
base=${base:A}
if [[ "$base" == "$PWD" || "$base" == "$PWD/"* || ! -w "$base" ]]; then
  base=${PWD:h}
fi
stage=$(/usr/bin/mktemp -d "$base/abf-build.XXXXXX") || fail "无法创建项目外的打包目录。"
trap '/bin/rmdir "$stage" 2>/dev/null || :' EXIT
print "正在编译并打包 abf…"
TMPDIR="$base" ABF_PACKAGE_OUT="$stage" npm run package || fail "编译或打包失败，请查看上方错误。"

# 只发布本次生成且检查通过的安装包。即使临时目录在另一个卷，也先写入同目录再替换。
built="$stage/abf.pkg"
[[ -f "$built" && ! -L "$built" && -s "$built" ]] || fail "没有生成新的安装包：$built"
/usr/bin/xar -tf "$built" | /usr/bin/grep -x 'Distribution' >/dev/null ||
  fail "安装包结构检查失败：$built"

out="$PWD/release"
pkg="$out/abf.pkg"
[[ ! -L "$out" && ! -L "$pkg" && ! -d "$pkg" ]] || fail "输出路径异常，请检查 $pkg"
/bin/mkdir -p "$out" || fail "无法创建 $out，安装包保留在 $built"
pending=$(/usr/bin/mktemp "$out/.abf.pkg.XXXXXX") || fail "无法写入 $out，安装包保留在 $built"
/bin/mv -f "$built" "$pending" || fail "无法将安装包移入 $out"
/bin/mv -f "$pending" "$pkg" || fail "无法替换 $pkg，安装包保留在 $pending"

print -r -- "编译成功，双击安装：$pkg"
if [[ -t 1 ]]; then
  /usr/bin/open -R "$pkg" || print -r -- "请在访达中打开 $out"
fi
