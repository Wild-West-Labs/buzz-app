import os

app_path = defines.get("app", "Buzz.app")
app_name = os.path.basename(app_path)
bg_path = defines.get("background", ".github/doodle-dmg/background.png")
vol_icon = defines.get("icon", "src-tauri/icons/icon.icns")

format = "UDZO"
size = None
files = [app_path]
symlinks = {"Applications": "/Applications"}
badge_icon = vol_icon

icon_locations = {
    app_name: (165, 172),
    "Applications": (435, 172),
}

background = bg_path
show_status_bar = False
show_tab_view = False
show_toolbar = False
show_pathbar = False
show_sidebar = False
sidebar_width = 0
window_rect = ((200, 120), (600, 380))
default_view = "icon-view"
show_icon_preview = False
include_icon_view_settings = "auto"
arrange_by = None
grid_offset = (0, 0)
grid_spacing = 100
scroll_position = (0, 0)
label_pos = "bottom"
text_size = 13
icon_size = 104
