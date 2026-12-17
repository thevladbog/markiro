package app.markiro.handheld.core.storage

import android.content.Context
import androidx.room.Room
import app.markiro.handheld.core.auth.OperatorAuth
import app.markiro.handheld.core.auth.OperatorRoster
import app.markiro.handheld.core.print.PrinterDao
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import javax.inject.Singleton

@Module
@InstallIn(SingletonComponent::class)
object StorageModule {
    @Provides
    @Singleton
    fun database(@ApplicationContext context: Context): HandheldDatabase =
        Room.databaseBuilder(context, HandheldDatabase::class.java, "handheld.db")
            .addMigrations(
                MIGRATION_1_2, MIGRATION_2_3, MIGRATION_3_4, MIGRATION_4_5, MIGRATION_5_6, MIGRATION_6_7, MIGRATION_7_8,
                MIGRATION_8_9, MIGRATION_9_10, MIGRATION_10_11, MIGRATION_11_12, MIGRATION_12_13, MIGRATION_13_14, MIGRATION_14_15,
                MIGRATION_15_16, MIGRATION_16_17, MIGRATION_17_18, MIGRATION_18_19, MIGRATION_19_20, MIGRATION_20_21, MIGRATION_21_22, MIGRATION_22_23, MIGRATION_23_24, MIGRATION_24_25, MIGRATION_25_26, MIGRATION_26_27, MIGRATION_27_28, MIGRATION_28_29, MIGRATION_29_30,
            )
            .build().also { db -> db.grants.sample = { app.markiro.handheld.core.grants.AndroidGrantClock.sample(context) } }

    @Provides
    fun printerDao(db: HandheldDatabase): PrinterDao = db.printerDao()

    @Provides
    fun inventoryTaskDao(db: HandheldDatabase): InventoryTaskDao = db.inventoryTaskDao()

    @Provides
    fun inventorySnapshotCodeDao(db: HandheldDatabase): InventorySnapshotCodeDao = db.inventorySnapshotCodeDao()

    @Provides
    fun inventoryTerminalStateDao(db: HandheldDatabase): InventoryTerminalStateDao = db.inventoryTerminalStateDao()

    @Provides
    fun inventoryEventDao(db: HandheldDatabase): InventoryEventDao = db.inventoryEventDao()

    @Provides
    fun inventoryResultDao(db: HandheldDatabase): InventoryResultDao = db.inventoryResultDao()

    @Provides
    fun inventoryOutboxDao(db: HandheldDatabase): InventoryOutboxDao = db.inventoryOutboxDao()

    @Provides
    fun deviceConfigDao(db: HandheldDatabase): DeviceConfigDao = db.deviceConfigDao()

    @Provides
    fun operatorDao(db: HandheldDatabase): OperatorDao = db.operatorDao()

    @Provides
    fun shiftDao(db: HandheldDatabase): ShiftDao = db.shiftDao()

    @Provides
    fun setAssemblyDao(db: HandheldDatabase): SetAssemblyDao = db.setAssemblyDao()

    @Provides
    fun codeDao(db: HandheldDatabase): CodeDao = db.codeDao()

    @Provides
    fun scanEventDao(db: HandheldDatabase): ScanEventDao = db.scanEventDao()

    @Provides
    fun outboxDao(db: HandheldDatabase): OutboxDao = db.outboxDao()

    @Provides
    fun conflictDao(db: HandheldDatabase): ConflictDao = db.conflictDao()

    @Provides
    fun shiftCloseDao(db: HandheldDatabase): ShiftCloseDao = db.shiftCloseDao()

    @Provides
    fun writeoffOutboxDao(db: HandheldDatabase): WriteoffOutboxDao = db.writeoffOutboxDao()

    @Provides
    fun writeoffReasonDao(db: HandheldDatabase): WriteoffReasonDao = db.writeoffReasonDao()

    @Provides
    fun writeoffProductDao(db: HandheldDatabase): WriteoffProductDao = db.writeoffProductDao()

    @Provides
    fun writeoffPermissionDao(db: HandheldDatabase): WriteoffPermissionDao = db.writeoffPermissionDao()

    @Provides
    fun boxRegistryDao(db: HandheldDatabase): BoxRegistryDao = db.boxRegistryDao()

    @Provides
    fun palletMembershipDao(db: HandheldDatabase): PalletMembershipDao = db.palletMembershipDao()

    @Provides
    fun palletMembershipRemovalDao(db: HandheldDatabase): PalletMembershipRemovalDao = db.palletMembershipRemovalDao()

    @Provides
    fun palletProductDao(db: HandheldDatabase): PalletProductDao = db.palletProductDao()

    @Provides
    fun palletPermissionDao(db: HandheldDatabase): PalletPermissionDao = db.palletPermissionDao()

    @Provides
    fun palletLabelTemplateDao(db: HandheldDatabase): PalletLabelTemplateDao = db.palletLabelTemplateDao()

    @Provides
    fun operatorBadgeDao(db: HandheldDatabase): OperatorBadgeDao = db.operatorBadgeDao()

    @Provides
    fun hostOutboxDao(db: HandheldDatabase): HostOutboxDao = db.hostOutboxDao()

    @Provides
    @Singleton
    fun metaStore(db: HandheldDatabase): MetaStore = MetaStore(db)

    @Provides
    @Singleton
    fun credentialStore(@ApplicationContext context: Context): CredentialStore = EncryptedCredentialStore(context)

    @Provides
    @Singleton
    fun rosterStore(dao: OperatorDao, recovery: DeviceRecovery, badges: OperatorBadgeDao): RosterStore = RosterStore(dao, recovery, badges)

    @Provides
    fun roster(store: RosterStore): OperatorRoster = store

    @Provides
    fun operatorAuth(roster: OperatorRoster): OperatorAuth = OperatorAuth(roster)

    @Provides
    @Singleton
    fun deviceRecovery(db: HandheldDatabase, credential: CredentialStore): DeviceRecovery = DeviceRecovery(db, credential)

    @Provides
    fun deviceWipe(recovery: DeviceRecovery): DeviceWipe = DeviceWipe(recovery)
}
