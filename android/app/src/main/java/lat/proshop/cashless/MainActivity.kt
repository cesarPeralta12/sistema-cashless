package lat.proshop.cashless

import android.nfc.NfcAdapter
import android.nfc.Tag
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.viewModels

class MainActivity : ComponentActivity(), NfcAdapter.ReaderCallback {
    private val model: AppModel by viewModels()
    private var adapter: NfcAdapter? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        adapter = NfcAdapter.getDefaultAdapter(this)
        model.hayNfc.value = adapter != null
        setContent { CashlessApp(model) }
    }

    override fun onResume() {
        super.onResume()
        model.nfcActivo.value = adapter?.isEnabled == true
        // Modo lector: los toques llegan solo a esta app. Se aceptan todos los tipos de chip:
        // la manilla se identifica por el número de serie del chip.
        adapter?.enableReaderMode(
            this, this,
            NfcAdapter.FLAG_READER_NFC_A or NfcAdapter.FLAG_READER_NFC_B or NfcAdapter.FLAG_READER_NFC_F or
                NfcAdapter.FLAG_READER_NFC_V or NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK or NfcAdapter.FLAG_READER_NO_PLATFORM_SOUNDS,
            null,
        )
    }

    override fun onPause() {
        super.onPause()
        adapter?.disableReaderMode(this)
    }

    override fun onTagDiscovered(tag: Tag) {
        model.alLeerChip(tag.id.joinToString("") { "%02X".format(it) })
    }
}
