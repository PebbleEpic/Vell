# Upgrade from Vell development previews to 0.0.1

1. Keep the previous 0.9 or 0.10 development-preview ZIP and your project files as backups.
2. Extract the 0.0.1 portable runtime in a new directory. Do not copy the old source tree or compiled renderer into it.
3. Run `vell version` (Windows: `.\vell.cmd version`) and `vell doctor`.
4. Run `vell setup` to select your authorized provider. Supply credentials through the provider's standard environment variable or explicit setup.
5. Existing Vell state uses the same .vell directory and exact endpoint identities. Before opening an important prior session, make an owner-controlled backup of that state directory. Use `vell sessions` to inspect retained sessions; never automatically replay an interrupted task.
6. Review goals/checkpoints before resuming. Private candidate copies and old provider histories are not automatically transferred to another provider.

Native Windows/macOS behavior is not established by Linux tests. Compatibility of a specific pre-existing state record must be verified; keep the 0.9 binary if an older record needs recovery.

To uninstall the portable application, close Vell and remove its extracted directory. Saved Vell state under ~/.vell is separate and deliberately not removed automatically.
