#!/usr/bin/env python3
"""
Build and Apple-sign the `Moment Upload.shortcut` iOS Shortcut, then embed the
signed binary into `src/server/moment/shortcut-binary.ts` so the Astro Node
server can serve it directly with `Content-Type: application/x-shortcuts`.

Requires macOS `/usr/bin/shortcuts sign --mode anyone`.

After updating the shortcut actions, also import the signed `.shortcut` into the
macOS/iOS Shortcuts app, copy a fresh iCloud share link, and update
`MOMENT_SHORTCUT_ICLOUD_URL` in `src/scripts/home-shell-moment-studio.ts` so the
one-click iOS install button points to the latest version.
"""

from __future__ import annotations

import base64
import pathlib
import plistlib
import subprocess
import tempfile

SHORTCUT_NAME = "Moment Upload"
SHORTCUT_FILENAME = "Moment Upload.shortcut"
CONFIG_FILE_PATH = "moment-config.json"

# Deterministic UUIDs so regenerating produces a clean, reviewable plist
UUID_INPUT_TEXT = "6F4A9C10-7B3E-4E91-9A2D-000000000001"
UUID_NAMED_CFG = "6F4A9C10-7B3E-4E91-9A2D-000000000002"
UUID_SAVE_CFG = "6F4A9C10-7B3E-4E91-9A2D-000000000003"
UUID_GET_CFG = "6F4A9C10-7B3E-4E91-9A2D-000000000004"
UUID_CFG_DICT = "6F4A9C10-7B3E-4E91-9A2D-000000000005"
UUID_CFG_URL = "6F4A9C10-7B3E-4E91-9A2D-000000000006"
UUID_CFG_TOKEN = "6F4A9C10-7B3E-4E91-9A2D-000000000007"
UUID_STILL_JPG = "6F4A9C10-7B3E-4E91-9A2D-000000000008"
UUID_LIVE_FILTER = "6F4A9C10-7B3E-4E91-9A2D-000000000009"
UUID_LIVE_MOV = "6F4A9C10-7B3E-4E91-9A2D-00000000000A"
UUID_UPLOAD_LIVE = "6F4A9C10-7B3E-4E91-9A2D-00000000000B"
UUID_UPLOAD_STILL = "6F4A9C10-7B3E-4E91-9A2D-00000000000C"

GROUP_SETUP = "7A5B0D21-8C4F-4F02-8B3E-100000000001"
GROUP_CFG_MISSING = "7A5B0D21-8C4F-4F02-8B3E-100000000002"
GROUP_REPEAT = "7A5B0D21-8C4F-4F02-8B3E-100000000003"
GROUP_LIVE = "7A5B0D21-8C4F-4F02-8B3E-100000000004"


def token_attachment(value: dict) -> dict:
    return {
        "WFSerializationType": "WFTextTokenAttachment",
        "Value": value,
    }


def action_output(uuid: str, name: str) -> dict:
    return token_attachment(
        {
            "Type": "ActionOutput",
            "OutputUUID": uuid,
            "OutputName": name,
        }
    )


def extension_input() -> dict:
    return token_attachment({"Type": "ExtensionInput"})


def repeat_item() -> dict:
    return token_attachment(
        {
            "Type": "Variable",
            "VariableName": "Repeat Item",
        }
    )


def text_token_string(text: str, attachments: dict | None = None) -> dict:
    return {
        "WFSerializationType": "WFTextTokenString",
        "Value": {
            "string": text,
            "attachmentsByRange": attachments or {},
        },
    }


def conditional_var_input(uuid: str, name: str) -> dict:
    return {
        "Type": "Variable",
        "Variable": action_output(uuid, name),
    }


def make_auth_headers() -> dict:
    return {
        "WFSerializationType": "WFDictionaryFieldValue",
        "Value": {
            "WFDictionaryFieldValueItems": [
                {
                    "WFItemType": 0,
                    "WFKey": text_token_string("Authorization"),
                    "WFValue": text_token_string(
                        "Bearer \ufffc",
                        {
                            "{7, 1}": {
                                "Type": "ActionOutput",
                                "OutputUUID": UUID_CFG_TOKEN,
                                "OutputName": "Dictionary Value",
                            }
                        },
                    ),
                }
            ]
        },
    }


def make_form_file_item(field: str, uuid: str, name: str) -> dict:
    return {
        "WFItemType": 5,
        "WFKey": text_token_string(field),
        "WFValue": {
            "WFSerializationType": "WFTokenAttachmentParameterState",
            "Value": action_output(uuid, name),
        },
    }


def make_upload_action(action_uuid: str, include_live_video: bool) -> dict:
    form_items = [
        make_form_file_item("photo", UUID_STILL_JPG, "Converted Image"),
    ]
    if include_live_video:
        form_items.append(
            make_form_file_item("liveVideo", UUID_LIVE_MOV, "Encoded Media")
        )

    return {
        "WFWorkflowActionIdentifier": "is.workflow.actions.downloadurl",
        "WFWorkflowActionParameters": {
            "UUID": action_uuid,
            "WFURL": text_token_string(
                "\ufffc",
                {
                    "{0, 1}": {
                        "Type": "ActionOutput",
                        "OutputUUID": UUID_CFG_URL,
                        "OutputName": "Dictionary Value",
                    }
                },
            ),
            "WFHTTPMethod": "POST",
            "ShowHeaders": True,
            "WFHTTPHeaders": make_auth_headers(),
            "WFHTTPBodyType": "Form",
            "WFFormValues": {
                "WFSerializationType": "WFDictionaryFieldValue",
                "Value": {
                    "WFDictionaryFieldValueItems": form_items,
                },
            },
        },
    }


def build_shortcut_plist() -> dict:
    actions = [
        # 1. Coerce Shortcut Input to text to detect auto-setup JSON payload
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.gettext",
            "WFWorkflowActionParameters": {
                "UUID": UUID_INPUT_TEXT,
                "WFTextActionText": text_token_string(
                    "\ufffc",
                    {"{0, 1}": {"Type": "ExtensionInput"}},
                ),
            },
        },
        # 2. Auto-Config Branch: invoked by webpage via shortcuts://run-shortcut
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.conditional",
            "WFWorkflowActionParameters": {
                "GroupingIdentifier": GROUP_SETUP,
                "WFControlFlowMode": 0,
                "WFInput": conditional_var_input(UUID_INPUT_TEXT, "Text"),
                "WFCondition": 8,  # Begins With
                "WFConditionalActionString": '{"moment_setup":',
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.setitemname",
            "WFWorkflowActionParameters": {
                "UUID": UUID_NAMED_CFG,
                "WFInput": action_output(UUID_INPUT_TEXT, "Text"),
                "WFName": CONFIG_FILE_PATH,
                "WFDontIncludeFileExtension": True,
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.documentpicker.save",
            "WFWorkflowActionParameters": {
                "UUID": UUID_SAVE_CFG,
                "WFInput": action_output(UUID_NAMED_CFG, "Renamed Item"),
                "WFAskWhereToSave": False,
                "WFFileDestinationPath": CONFIG_FILE_PATH,
                "WFSaveFileOverwrite": True,
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.notification",
            "WFWorkflowActionParameters": {
                "WFNotificationActionTitle": SHORTCUT_NAME,
                "WFNotificationActionBody": "已自动配置完成！现在去「照片」App 选实况照片点分享 → Moment Upload 即可直传。",
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.exit",
            "WFWorkflowActionParameters": {},
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.conditional",
            "WFWorkflowActionParameters": {
                "GroupingIdentifier": GROUP_SETUP,
                "WFControlFlowMode": 2,
            },
        },
        # 3. Upload Mode: load saved config from Shortcuts/moment-config.json
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.documentpicker.open",
            "WFWorkflowActionParameters": {
                "UUID": UUID_GET_CFG,
                "WFShowFilePicker": False,
                "WFGetFilePath": CONFIG_FILE_PATH,
                "WFFileErrorIfNotFound": False,
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.conditional",
            "WFWorkflowActionParameters": {
                "GroupingIdentifier": GROUP_CFG_MISSING,
                "WFControlFlowMode": 0,
                "WFInput": conditional_var_input(UUID_GET_CFG, "File"),
                "WFCondition": 101,  # Does Not Have Any Value
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.notification",
            "WFWorkflowActionParameters": {
                "WFNotificationActionTitle": SHORTCUT_NAME,
                "WFNotificationActionBody": "尚未写入站点配置，请先在博客 Moment 页面点击「② 一键自动写入配置」。",
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.exit",
            "WFWorkflowActionParameters": {},
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.conditional",
            "WFWorkflowActionParameters": {
                "GroupingIdentifier": GROUP_CFG_MISSING,
                "WFControlFlowMode": 2,
            },
        },
        # 4. Parse endpoint URL + Bearer Token from saved JSON config
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.detect.dictionary",
            "WFWorkflowActionParameters": {
                "UUID": UUID_CFG_DICT,
                "WFInput": action_output(UUID_GET_CFG, "File"),
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.getvalueforkey",
            "WFWorkflowActionParameters": {
                "UUID": UUID_CFG_URL,
                "WFInput": action_output(UUID_CFG_DICT, "Dictionary"),
                "WFGetDictionaryValueType": "Value",
                "WFDictionaryKey": "url",
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.getvalueforkey",
            "WFWorkflowActionParameters": {
                "UUID": UUID_CFG_TOKEN,
                "WFInput": action_output(UUID_CFG_DICT, "Dictionary"),
                "WFGetDictionaryValueType": "Value",
                "WFDictionaryKey": "token",
            },
        },
        # 5. Repeat over every selected photo (supports single or multi-select!)
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.repeat.each",
            "WFWorkflowActionParameters": {
                "GroupingIdentifier": GROUP_REPEAT,
                "WFControlFlowMode": 0,
                "WFInput": extension_input(),
            },
        },
        # 5a. Convert still image to JPEG while preserving full Apple EXIF metadata
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.image.convert",
            "WFWorkflowActionParameters": {
                "UUID": UUID_STILL_JPG,
                "WFInput": repeat_item(),
                "WFImageFormat": "JPEG",
                "WFImageCompressionQuality": 0.92,
                "WFImagePreserveMetadata": True,
            },
        },
        # 5b. Locale-independent Live Photo check using Filter Photos
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.filter.photos",
            "WFWorkflowActionParameters": {
                "UUID": UUID_LIVE_FILTER,
                "WFContentItemInputParameter": repeat_item(),
                "WFContentItemFilter": {
                    "WFSerializationType": "WFContentPredicateTableTemplate",
                    "Value": {
                        "WFActionParameterFilterPrefix": 1,
                        "WFContentPredicateBoundedDate": False,
                        "WFActionParameterFilterTemplates": [
                            {
                                "Operator": 4,
                                "Property": "Photo Type",
                                "Removable": True,
                                "Values": {
                                    "Enumeration": {
                                        "Value": "Live Photo",
                                        "WFSerializationType": "WFStringSubstitutableState",
                                    }
                                },
                            }
                        ],
                    },
                },
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.conditional",
            "WFWorkflowActionParameters": {
                "GroupingIdentifier": GROUP_LIVE,
                "WFControlFlowMode": 0,
                "WFInput": conditional_var_input(UUID_LIVE_FILTER, "Photos"),
                "WFCondition": 100,  # Has Any Value
            },
        },
        # 5c. Live Photo branch: extract native .mov clip & upload photo + liveVideo
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.encodemedia",
            "WFWorkflowActionParameters": {
                "UUID": UUID_LIVE_MOV,
                "WFMedia": repeat_item(),
                "WFMediaAudioOnly": False,
                "WFMediaSize": "Passthrough",
            },
        },
        make_upload_action(UUID_UPLOAD_LIVE, include_live_video=True),
        # 5d. Standard Photo branch: upload still JPEG only (no Encode Media error)
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.conditional",
            "WFWorkflowActionParameters": {
                "GroupingIdentifier": GROUP_LIVE,
                "WFControlFlowMode": 1,  # Otherwise
            },
        },
        make_upload_action(UUID_UPLOAD_STILL, include_live_video=False),
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.conditional",
            "WFWorkflowActionParameters": {
                "GroupingIdentifier": GROUP_LIVE,
                "WFControlFlowMode": 2,
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.repeat.each",
            "WFWorkflowActionParameters": {
                "GroupingIdentifier": GROUP_REPEAT,
                "WFControlFlowMode": 2,
            },
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.notification",
            "WFWorkflowActionParameters": {
                "WFNotificationActionTitle": SHORTCUT_NAME,
                "WFNotificationActionBody": "照片已上传到 Moment！",
            },
        },
    ]

    return {
        "WFWorkflowMinimumClientVersion": 900,
        "WFWorkflowMinimumClientVersionString": "900",
        "WFWorkflowClientVersion": "2605.0.5",
        "WFWorkflowHasShortcutInputVariables": True,
        "WFWorkflowHasOutputFallback": False,
        "WFWorkflowIcon": {
            "WFWorkflowIconStartColor": 4282601983,
            "WFWorkflowIconGlyphNumber": 59771,
        },
        "WFWorkflowTypes": ["ActionExtension", "NCWidget", "WatchKit"],
        "WFWorkflowInputContentItemClasses": [
            "WFPhotoMediaContentItem",
            "WFImageContentItem",
            "WFGenericFileContentItem",
            "WFStringContentItem",
        ],
        "WFWorkflowNoInputBehavior": {
            "Name": "WFWorkflowNoInputBehaviorAskForInput",
            "Parameters": {
                "ItemClass": "WFPhotoMediaContentItem",
            },
        },
        "WFWorkflowImportQuestions": [],
        "WFWorkflowActions": actions,
    }


def main() -> None:
    repo_root = pathlib.Path(__file__).resolve().parent.parent
    out_ts = repo_root / "src" / "server" / "moment" / "shortcut-binary.ts"

    with tempfile.TemporaryDirectory(prefix="moment-shortcut-") as tmpdir:
        tmp_path = pathlib.Path(tmpdir)
        unsigned_path = tmp_path / "unsigned.shortcut"
        signed_path = tmp_path / "signed.shortcut"

        plist_data = build_shortcut_plist()
        with unsigned_path.open("wb") as f:
            plistlib.dump(plist_data, f, fmt=plistlib.FMT_BINARY)

        subprocess.run(["plutil", "-lint", str(unsigned_path)], check=True)
        subprocess.run(
            [
                "shortcuts",
                "sign",
                "--mode",
                "anyone",
                "--input",
                str(unsigned_path),
                "--output",
                str(signed_path),
            ],
            check=True,
        )

        signed_bytes = signed_path.read_bytes()

    b64 = base64.b64encode(signed_bytes).decode("ascii")
    wrapped_lines = "\n".join(
        f'  "{b64[i : i + 96]}" +' for i in range(0, len(b64), 96)
    ).rstrip(" +")

    ts_source = f"""// Auto-generated by `python3 scripts/generate-moment-shortcut.py`
// Signed with macOS `/usr/bin/shortcuts sign --mode anyone` (contains zero secrets or personal domains).

export const MOMENT_SHORTCUT_NAME = "{SHORTCUT_NAME}";
export const MOMENT_SHORTCUT_FILENAME = "{SHORTCUT_FILENAME}";

export const MOMENT_SHORTCUT_BASE64 =
{wrapped_lines};

let cachedBytes: Uint8Array | null = null;

export function getMomentShortcutBytes(): Uint8Array {{
  if (!cachedBytes) {{
    cachedBytes = new Uint8Array(
      Buffer.from(MOMENT_SHORTCUT_BASE64, "base64"),
    );
  }}
  return cachedBytes;
}}
"""
    out_ts.write_text(ts_source, encoding="utf-8")
    print(
        f"Signed {SHORTCUT_FILENAME} ({len(signed_bytes)} bytes) -> {out_ts.relative_to(repo_root)}"
    )
    print(
        "Reminder: if shortcut actions changed, import the signed file in Shortcuts, "
        "copy a new iCloud share link, and update MOMENT_SHORTCUT_ICLOUD_URL in "
        "src/scripts/home-shell-moment-studio.ts."
    )


if __name__ == "__main__":
    main()
