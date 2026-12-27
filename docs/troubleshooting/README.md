# Troubleshooting

Start in the affected server's **Overview**. **Run diagnostics** checks the installation and recent errors. **Troubleshoot** opens the guide for a warning. Search **Help** by symptom or paste one error line if no warning appears.

| Symptom | First check |
| --- | --- |
| Server stopped | Open **View analysis** and compare the evidence with the first error in **Console**. Exit code 1 alone does not tell you the cause. |
| Java ran out of memory | If **Review RAM change** appears, compare the estimate with the other workloads on this PC. Approve the change or select **Adjust manually**. Start once and repeat the activity that caused the crash. If memory keeps climbing, check recent mod changes. |
| Port already in use | Stop the duplicate server or choose **Review server port → Find a free port**. Review the suggested number and save. Update the address you share after restarting. |
| Friends cannot join | Run **Test local connection**. If local status succeeds, try a second device on the home network, then a friend outside it. Check **Connectivity** for router and firewall findings. |
| Sudden terrain edges | Record coordinates and check the same spot from another client. Compare dates, generator settings, packs and versions on a copy of the world. Search **World generation** in Help. Deleting chunks can erase builds. |
| Lag when exploring | Compare existing and new terrain. Check available memory, disk space and tick time during the slowdown. Search **Lag** for profiling steps. |
| A modpack stopped working | Compare the exact client, server pack and loader releases. Keep a verified backup before changing files or rolling back. |

To see a dismissed warning again, open **Help → Restore dismissed issue notices**. An unknown crash may still need investigation. A clean local scan cannot verify an internet route or the contents of every chunk.

## Reporting a problem

Include the version from **Settings → About**, the operation ID if shown, what changed and how to reproduce it. **Create support bundle** saves a ZIP locally. Review it before sharing. Recognized credentials are redacted, but names, UUIDs, IP addresses, private paths and unrecognized secrets may remain. Leave out worlds, server JARs and API keys.

## References

- [Help sources and limits](../research/MINECRAFT-SERVER-HELP-SOURCES.md)
- [Networking behavior](../operations/NETWORKING.md)
- [Windows Firewall access](../security/WINDOWS-FIREWALL-ACCESS.md)
- [Backup safety](../operations/BACKUP-SAFETY.md)
- [Known bugs](BUG-REGISTER.md)
- [Product friction register](PRODUCT-FRICTION-REGISTER.md)
- [Backend presentation gaps](WEBUI-BACKEND-GAPS.md)
