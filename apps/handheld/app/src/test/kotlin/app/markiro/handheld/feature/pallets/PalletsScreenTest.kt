package app.markiro.handheld.feature.pallets

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.markiro.handheld.core.host.WarehouseDraft
import app.markiro.handheld.core.host.WarehouseOrder
import app.markiro.handheld.core.host.WarehouseProgress
import org.junit.Assert.assertEquals
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.markiro.handheld.core.design.MarkiroTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The «Палеты» app bar's disassemble action, gated on `closedPalletCount`
 * exactly like the exceptions hub row it shares its wording with: nothing
 * closed on this device yet means the action must not open onto an instant
 * refusal screen.
 */
@RunWith(AndroidJUnit4::class)
class PalletsScreenTest {
    @get:Rule
    val compose = createComposeRule()

    private fun render(closedPalletCount: Int, cb: PalletsCallbacks = PalletsCallbacks()) {
        compose.setContent { MarkiroTheme { PalletsRoute(PalletsUi(closedPalletCount = closedPalletCount), cb) } }
    }

    @Test
    @org.robolectric.annotation.Config(qualifiers = "ru-w320dp-h520dp-mdpi")
    fun preprintedOrderOffersBothWarehouseSequencesAndOrdinaryPrinting() {
        var chosen: WarehouseOrder? = null
        val pool = WarehouseProgress(WarehouseDraft(WarehouseOrder.PALLET_FIRST), 10)
        compose.setContent {
            MarkiroTheme { PalletsRoute(PalletsUi(pool = pool), PalletsCallbacks(onOrder = { chosen = it })) }
        }
        compose.onNodeWithText("Сканируйте SSCC палеты").assertIsDisplayed()
        compose.onAllNodes(androidx.compose.ui.test.hasText("Палета → Короба"))[0].performClick()
        compose.onNodeWithText("Печать при закрытии").assertIsDisplayed()
        compose.onNodeWithText("Короба → Палета").performClick()
        assertEquals(WarehouseOrder.BOXES_FIRST, chosen)
    }

    @Test
    fun noClosedPalletsDisablesTheDisassembleActionAndSaysWhy() {
        render(closedPalletCount = 0)
        compose.onNode(hasContentDescription("Расформировать палет", substring = true)).assertIsNotEnabled()
        compose.onNode(hasContentDescription("Нет закрытых палетов", substring = true)).assertIsDisplayed()
    }

    @Test
    fun aClosedPalletEnablesTheDisassembleAction() {
        render(closedPalletCount = 1)
        compose.onNode(hasContentDescription("Расформировать палет", substring = true)).assertIsEnabled()
    }
}
