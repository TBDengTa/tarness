; ---------------------------------------------------------------------------
; Tarness 定制安装壳（亮色系）—— electron-builder NSIS include
; ---------------------------------------------------------------------------
; electron-builder 把本文件放在 installer.nsi 之前预处理，下面用它的钩子宏定制
; 欢迎页 / 安装设置页 / 完成页 / 安装后动作 / 卸载清理，不改动内置模板的静默安装
; 参数（--updated /S --force-run），这样应用内自动更新才能继续工作。
;
; 安装设置页收集的内容：
;   安装位置（程序目录）、本地存储根目录（自动建 4 个子目录并写 storage-policy.json）、
;   创建桌面快捷方式、开机自动启动、自动更新、接收预览版更新（Canary）。
; 选择结果写入 HKCU\Software\Tarness，应用首次启动时读取（update-prefs.json 不存在时）。
; 静默安装 / 自动更新（/S）时跳过所有界面和设置逻辑，保留用户已有配置。
; ---------------------------------------------------------------------------

!include "LogicLib.nsh"
!include "WinMessages.nsh"
!include "nsDialogs.nsh"
; StrContains.nsh 定义的是 Function（会在 -WX 下对未引用报错），只有安装程序用到它
!ifndef BUILD_UNINSTALLER
  !include "StrContains.nsh"
!endif

!define TARNESS_REG_KEY "Software\Tarness"
!define TARNESS_RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"
!define TARNESS_POLICY_FILE "$APPDATA\Tarness\storage-policy.json"
!define TARNESS_CHAT_ROOT "$APPDATA\tarness\dsh-home"

; 变量只在安装程序里使用（卸载程序构建带着 BUILD_UNINSTALLER，声明了会报 6001 未使用告警）
!ifndef BUILD_UNINSTALLER
Var TarnessInstallDir
Var TarnessStorageRoot
Var TarnessPrevStorageRoot
Var TarnessDesktopIcon
Var TarnessAutoStart
Var TarnessAutoUpdate
Var TarnessPreviewChannel

Var TarnessInstallEdit
Var TarnessStorageEdit
Var TarnessInstallBrowse
Var TarnessStorageBrowse
Var TarnessDesktopCheck
Var TarnessAutoStartCheck
Var TarnessAutoUpdateCheck
Var TarnessPreviewCheck
!endif

; 强制按当前用户安装：隐藏 electron-builder 的“为所有用户 / 仅为我安装”选择页
!macro customInstallmode
  StrCpy $isForceCurrentInstall "1"
!macroend

; 欢迎页：复用 MUI 欢迎页，只换文案（左侧 164x314 品牌图来自 installerSidebar.bmp）
!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "欢迎安装 Tarness"
  !define MUI_WELCOMEPAGE_TITLE_3LINES
  !define MUI_WELCOMEPAGE_TEXT "AI Agent 工作台 · 版本 ${VERSION}$\r$\n$\r$\n接下来可以设置安装位置、本地存储根目录，以及快捷方式、开机自启动、自动更新等选项。$\r$\n$\r$\n点击“下一步”继续。"
  !insertmacro MUI_PAGE_WELCOME
!macroend

; 安装设置页：安装位置 + 本地存储根目录 + 四个开关
!macro customPageAfterChangeDir
  Page custom TarnessSettingsCreate TarnessSettingsLeave
!macroend

; 完成页：保留“立即启动 Tarness”
!macro customFinishPage
  Function TarnessFinishLaunch
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endif}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd
  !define MUI_FINISHPAGE_TITLE "Tarness 安装完成"
  !define MUI_FINISHPAGE_TITLE_3LINES
  !define MUI_FINISHPAGE_TEXT "Tarness 已成功安装到你的电脑。$\r$\n$\r$\n点击“完成”关闭安装程序。"
  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_TEXT "立即启动 Tarness"
  !define MUI_FINISHPAGE_RUN_FUNCTION "TarnessFinishLaunch"
  !insertmacro MUI_PAGE_FINISH
!macroend

!ifndef BUILD_UNINSTALLER

Function TarnessSettingsCreate
  ${If} ${Silent}
    Abort
  ${EndIf}

  ; 页眉标题 / 副标题（与 MUI_HEADER_TEXT 等效，避免依赖 MUI 头文件的包含顺序）
  GetDlgItem $0 $HWNDPARENT 1037
  SendMessage $0 ${WM_SETTEXT} 0 "STR:安装设置"
  GetDlgItem $0 $HWNDPARENT 1038
  SendMessage $0 ${WM_SETTEXT} 0 "STR:选择安装位置、本地存储根目录与附加选项"

  ; 预填：程序目录取当前 $INSTDIR；存储根目录优先沿用上次安装记录
  StrCpy $TarnessInstallDir $INSTDIR
  ReadRegStr $TarnessPrevStorageRoot HKCU "${TARNESS_REG_KEY}" "StorageRoot"
  StrCpy $TarnessStorageRoot $TarnessPrevStorageRoot
  ${If} $TarnessStorageRoot == ""
    StrCpy $TarnessStorageRoot "$PROFILE\TarnessData"
    StrCpy $0 "D:\"
    System::Call 'kernel32::GetDriveType(tr0)i.r1'
    ${If} $1 == 3
      StrCpy $TarnessStorageRoot "D:\TarnessData"
    ${EndIf}
  ${EndIf}

  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}

  ; 行 1：安装位置（程序目录）
  ${NSD_CreateLabel} 0 0 300u 12u "安装位置（程序目录）"
  Pop $0
  ${NSD_CreateText} 0 11u 238u 13u "$TarnessInstallDir"
  Pop $TarnessInstallEdit
  ${NSD_CreateButton} 244u 10u 56u 15u "更改…"
  Pop $TarnessInstallBrowse
  ${NSD_OnClick} $TarnessInstallBrowse TarnessBrowseInstallDir

  ; 行 2：本地存储根目录
  ${NSD_CreateLabel} 0 32u 300u 12u "本地存储根目录"
  Pop $0
  ${NSD_CreateText} 0 43u 238u 13u "$TarnessStorageRoot"
  Pop $TarnessStorageEdit
  ${NSD_CreateButton} 244u 42u 56u 15u "更改…"
  Pop $TarnessStorageBrowse
  ${NSD_OnClick} $TarnessStorageBrowse TarnessBrowseStorageDir
  ${NSD_CreateLabel} 0 60u 300u 22u "文件夹不存在时会自动创建，并在其下建立 Workspace、ChatHistory、Downloads、InfiniteCanvas 四个子文件夹。"
  Pop $0

  ; 四个开关
  ${NSD_CreateCheckbox} 0 86u 300u 12u "创建桌面快捷方式"
  Pop $TarnessDesktopCheck
  ${NSD_Check} $TarnessDesktopCheck
  ${NSD_CreateCheckbox} 0 101u 300u 12u "开机自动启动"
  Pop $TarnessAutoStartCheck
  ${NSD_Check} $TarnessAutoStartCheck
  ${NSD_CreateCheckbox} 0 116u 300u 12u "自动更新"
  Pop $TarnessAutoUpdateCheck
  ${NSD_Check} $TarnessAutoUpdateCheck
  ${NSD_CreateCheckbox} 0 131u 300u 12u "接收预览版更新（Canary）"
  Pop $TarnessPreviewCheck
  ${NSD_CreateLabel} 14u 144u 286u 11u "提前体验 Canary 预览版，可随时在设置中修改。"
  Pop $0

  nsDialogs::Show
FunctionEnd

Function TarnessBrowseInstallDir
  Pop $0
  ${NSD_GetText} $TarnessInstallEdit $1
  StrCpy $2 "$1"
  ${If} $2 == ""
    StrCpy $2 "$PROFILE"
  ${EndIf}
  nsDialogs::SelectFolderDialog "选择安装位置" "$2"
  Pop $0
  ${If} $0 == "error"
    Return
  ${EndIf}
  ${If} $0 == ""
    Return
  ${EndIf}
  ${StrContains} $1 "Tarness" $0
  ${If} $1 == ""
    ${StrContains} $1 "tarness" $0
    ${If} $1 == ""
      StrCpy $0 "$0\Tarness"
    ${EndIf}
  ${EndIf}
  ${NSD_SetText} $TarnessInstallEdit "$0"
FunctionEnd

Function TarnessBrowseStorageDir
  Pop $0
  ${NSD_GetText} $TarnessStorageEdit $1
  StrCpy $2 "$1"
  ${If} $2 == ""
    StrCpy $2 "$PROFILE"
  ${EndIf}
  nsDialogs::SelectFolderDialog "选择本地存储根目录" "$2"
  Pop $0
  ${If} $0 == "error"
    Return
  ${EndIf}
  ${If} $0 == ""
    Return
  ${EndIf}
  ${NSD_SetText} $TarnessStorageEdit "$0"
FunctionEnd

; 校验 $R2 是否绝对路径：结果放 $R3（"1" 是 / "0" 否）
Function TarnessIsAbsolute
  StrCpy $R3 "0"
  StrLen $R4 $R2
  ${If} $R4 >= 3
    StrCpy $R5 $R2 2
    ${If} $R5 == "\\"
      StrCpy $R3 "1"
    ${Else}
      StrCpy $R5 $R2 1 1
      ${If} $R5 == ":"
        StrCpy $R3 "1"
      ${EndIf}
    ${EndIf}
  ${EndIf}
FunctionEnd

Function TarnessSettingsLeave
  ${NSD_GetText} $TarnessInstallEdit $TarnessInstallDir
  ${NSD_GetText} $TarnessStorageEdit $TarnessStorageRoot
  ${NSD_GetState} $TarnessDesktopCheck $TarnessDesktopIcon
  ${NSD_GetState} $TarnessAutoStartCheck $TarnessAutoStart
  ${NSD_GetState} $TarnessAutoUpdateCheck $TarnessAutoUpdate
  ${NSD_GetState} $TarnessPreviewCheck $TarnessPreviewChannel

  ; ---- 安装位置：去尾部反斜杠（"X:\" 除外）并校验 ----
  StrCpy $R2 $TarnessInstallDir
  StrLen $R4 $R2
  ${If} $R4 > 3
    StrCpy $R5 $R2 1 -1
    ${If} $R5 == "\"
      StrCpy $R2 $R2 -1
    ${EndIf}
  ${EndIf}
  ${If} $R2 == ""
    MessageBox MB_ICONEXCLAMATION|MB_OK "请填写安装位置。"
    Abort
  ${EndIf}
  Call TarnessIsAbsolute
  ${If} $R3 != "1"
    MessageBox MB_ICONEXCLAMATION|MB_OK "安装位置必须是绝对路径，例如 D:\Programs\Tarness。"
    Abort
  ${EndIf}
  StrCpy $TarnessInstallDir $R2

  ; ---- 本地存储根目录：去尾部反斜杠并校验 ----
  StrCpy $R2 $TarnessStorageRoot
  StrLen $R4 $R2
  ${If} $R4 > 3
    StrCpy $R5 $R2 1 -1
    ${If} $R5 == "\"
      StrCpy $R2 $R2 -1
    ${EndIf}
  ${EndIf}
  ${If} $R2 == ""
    MessageBox MB_ICONEXCLAMATION|MB_OK "请填写本地存储根目录。"
    Abort
  ${EndIf}
  Call TarnessIsAbsolute
  ${If} $R3 != "1"
    MessageBox MB_ICONEXCLAMATION|MB_OK "本地存储根目录必须是绝对路径，例如 D:\TarnessData。"
    Abort
  ${EndIf}
  StrLen $R4 $R2
  ${If} $R4 < 4
    MessageBox MB_ICONEXCLAMATION|MB_OK "请不要直接使用磁盘根目录，建议在其下新建文件夹（例如 D:\TarnessData）。"
    Abort
  ${EndIf}
  ${If} $R2 == $TarnessInstallDir
    MessageBox MB_ICONEXCLAMATION|MB_OK "本地存储根目录不能与安装位置相同。"
    Abort
  ${EndIf}
  StrCpy $TarnessStorageRoot $R2

  ; 应用新的程序目录
  StrCpy $INSTDIR $TarnessInstallDir
FunctionEnd

; 输入 $R0 字符串，返回把反斜杠换成正斜杠后的字符串（写入 JSON 用）
Function TarnessToSlashes
  Exch $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  StrLen $R2 $R0
  StrCpy $R1 0
  StrCpy $R4 ""
  tarness_slashes_loop:
    IntCmp $R1 $R2 tarness_slashes_done
    StrCpy $R3 $R0 1 $R1
    StrCmp $R3 "\" 0 +2
      StrCpy $R3 "/"
    StrCpy $R4 "$R4$R3"
    IntOp $R1 $R1 + 1
    Goto tarness_slashes_loop
  tarness_slashes_done:
  StrCpy $R0 $R4
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Exch $R0
FunctionEnd

; 把 $TarnessStorageRoot 写进 %APPDATA%\Tarness\storage-policy.json（四个类别指向统一根下的子目录）
Function TarnessWriteStoragePolicy
  Push $R0
  Push $R2
  Push $R3

  StrCpy $R2 $TarnessStorageRoot
  Push $R2
  Call TarnessToSlashes
  Pop $R3

  CreateDirectory "$APPDATA\Tarness"
  FileOpen $R0 "${TARNESS_POLICY_FILE}" w
  ${If} $R0 != ""
    FileWrite $R0 "{$\r$\n"
    FileWrite $R0 '  "version": 1,$\r$\n'
    FileWrite $R0 '  "defaultWorkspace": "$R3/Workspace",$\r$\n'
    FileWrite $R0 '  "chatHistory": "$R3/ChatHistory",$\r$\n'
    FileWrite $R0 '  "downloads": "$R3/Downloads",$\r$\n'
    FileWrite $R0 '  "canvasProjects": "$R3/InfiniteCanvas"$\r$\n'
    FileWrite $R0 "}$\r$\n"
    FileClose $R0
  ${EndIf}

  Pop $R3
  Pop $R2
  Pop $R0
FunctionEnd

; 输入 $R0=链接路径、$R1=目标目录：不存在则建 junction；是空目录/空链接则替换为 junction；
; 已有内容（或已是指向非空目录的链接）则原样保留，不碰用户已有聊天记录。
Function TarnessConnectDir
  Push $R2
  ${If} ${FileExists} "$R0\*.*"
    ; 已有内容：保留现状
  ${ElseIf} ${FileExists} "$R0"
    ; 空目录或空链接：移除后重建为 junction
    RMDir "$R0"
    nsExec::ExecToLog 'cmd.exe /c mklink /J "$R0" "$R1"'
    Pop $R2
  ${Else}
    nsExec::ExecToLog 'cmd.exe /c mklink /J "$R0" "$R1"'
    Pop $R2
  ${EndIf}
  Pop $R2
FunctionEnd

; 聊天记录目录链接：OMP 固定读写 %APPDATA%\tarness\dsh-home\sessions，
; 用目录链接（junction，无需管理员）指向 $TarnessStorageRoot\ChatHistory\sessions
Function TarnessEnsureChatLinks
  Push $R0
  Push $R1
  CreateDirectory "${TARNESS_CHAT_ROOT}"
  CreateDirectory "${TARNESS_CHAT_ROOT}\archive"

  StrCpy $R0 "${TARNESS_CHAT_ROOT}\sessions"
  StrCpy $R1 "$TarnessStorageRoot\ChatHistory\sessions"
  Call TarnessConnectDir

  StrCpy $R0 "${TARNESS_CHAT_ROOT}\archive\sessions"
  StrCpy $R1 "$TarnessStorageRoot\ChatHistory\archive\sessions"
  Call TarnessConnectDir

  Pop $R1
  Pop $R0
FunctionEnd

!endif ; BUILD_UNINSTALLER

; 安装收尾：写入设置、建目录、写存储策略、建快捷方式/自启动（仅交互式安装，/S 静默与自动更新不动）
!macro customInstall
  ${IfNot} ${Silent}
  ${AndIfNot} ${isUpdated}
    ; 上次安装记录的存储根目录（用于判断是否需要重写 storage-policy.json）
    ReadRegStr $TarnessPrevStorageRoot HKCU "${TARNESS_REG_KEY}" "StorageRoot"

    WriteRegStr HKCU "${TARNESS_REG_KEY}" "InstallDir" "$INSTDIR"
    WriteRegStr HKCU "${TARNESS_REG_KEY}" "StorageRoot" "$TarnessStorageRoot"

    ; 桌面快捷方式（模板刚建好，勾掉就删）
    ${If} $TarnessDesktopIcon == "1"
      WriteRegStr HKCU "${TARNESS_REG_KEY}" "DesktopShortcut" "1"
    ${Else}
      WriteRegStr HKCU "${TARNESS_REG_KEY}" "DesktopShortcut" "0"
      Delete "$newDesktopLink"
      System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
    ${EndIf}

    ; 开机自动启动
    ${If} $TarnessAutoStart == "1"
      WriteRegStr HKCU "${TARNESS_REG_KEY}" "AutoStart" "1"
      WriteRegStr HKCU "${TARNESS_RUN_KEY}" "Tarness" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
    ${Else}
      WriteRegStr HKCU "${TARNESS_REG_KEY}" "AutoStart" "0"
      DeleteRegValue HKCU "${TARNESS_RUN_KEY}" "Tarness"
    ${EndIf}

    ; 自动更新 / 预览版通道（应用首次启动时写入 update-prefs.json 初值）
    ${If} $TarnessAutoUpdate == "1"
      WriteRegStr HKCU "${TARNESS_REG_KEY}" "AutoUpdate" "1"
    ${Else}
      WriteRegStr HKCU "${TARNESS_REG_KEY}" "AutoUpdate" "0"
    ${EndIf}
    ${If} $TarnessPreviewChannel == "1"
      WriteRegStr HKCU "${TARNESS_REG_KEY}" "UpdateChannel" "canary"
    ${Else}
      WriteRegStr HKCU "${TARNESS_REG_KEY}" "UpdateChannel" "stable"
    ${EndIf}

    ; 本地存储根目录：创建四个子目录
    CreateDirectory "$TarnessStorageRoot\Workspace"
    CreateDirectory "$TarnessStorageRoot\ChatHistory\sessions"
    CreateDirectory "$TarnessStorageRoot\ChatHistory\archive\sessions"
    CreateDirectory "$TarnessStorageRoot\Downloads"
    CreateDirectory "$TarnessStorageRoot\InfiniteCanvas\projects"

    ; 根目录有变化（或首次安装、策略文件缺失）时重写 storage-policy.json；
    ; 否则保留用户在应用“保存位置”里做的调整。
    StrCpy $R0 "0"
    ${If} $TarnessStorageRoot != $TarnessPrevStorageRoot
      StrCpy $R0 "1"
    ${ElseIf} ${FileExists} "${TARNESS_POLICY_FILE}"
      StrCpy $R0 "0"
    ${Else}
      StrCpy $R0 "1"
    ${EndIf}
    ${If} $R0 == "1"
      Call TarnessWriteStoragePolicy
    ${EndIf}

    ; 聊天记录目录链接（已存在则跳过，不覆盖用户改过的聊天记录位置）
    Call TarnessEnsureChatLinks
  ${EndIf}
!macroend

; 卸载：清掉本程序写入的注册表（自启动项、安装器设置）；数据目录与 storage-policy.json 保留
!macro customUnInstall
  DeleteRegValue HKCU "${TARNESS_RUN_KEY}" "Tarness"
  DeleteRegKey HKCU "${TARNESS_REG_KEY}"
!macroend